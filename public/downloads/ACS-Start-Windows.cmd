<# :
@echo off
rem ACS B412: starter for a Windows server of the station. Double-click it; Windows asks for administrator rights.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$f='%~f0'; iex ([IO.File]::ReadAllText($f, [Text.Encoding]::UTF8))"
if errorlevel 1 pause
exit /b %errorlevel%
#>
# ACS: стартовый пакет Windows-сервера станции (B412).
# Готовит Windows к тому, чтобы HUB поставил на него агент ACS сам:
#   1) проверяет связь с HUB: по туннелю WireGuard (10.70.0.3) и напрямую по локальной сети (ищет HUB по порту 1795);
#   2) ставит и запускает OpenSSH Server (компонент Windows, иначе официальный MSI Win32-OpenSSH с GitHub);
#   3) открывает SSH (22/tcp) и ping только для HUB (его адрес в туннеле и в локальной сети);
#   4) по желанию создаёт отдельную учётную запись администратора «acshub» для HUB;
#   5) проверяет драйвер IPMI (вентиляторы через BMC изнутри).
# Дальше на сайте: «Нагрузка» → «ПК в шкафах и лаборатории» → «+ Подключить ПК».
# HUB по SSH поставит свой ключ, агент, службу вентиляторов «ACS Fan» и автообновление «ACS Update».
# Журнал: %ProgramData%\ACS\acs-start.log. Пароли не записываются никуда.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Any error: show it and keep the window open (the log has it too)
trap {
  Write-Host ''
  Write-Host ('ОШИБКА: ' + $_.Exception.Message) -ForegroundColor Red
  Write-Host ('  где: строка ' + $_.InvocationInfo.ScriptLineNumber + ': ' + $_.InvocationInfo.Line.Trim()) -ForegroundColor Red
  Write-Host ('  журнал: ' + (Join-Path $env:ProgramData 'ACS\acs-start.log') + ' — пришлите его или снимок этого окна')
  try { Stop-Transcript | Out-Null } catch {}
  Read-Host 'Нажмите Enter, чтобы закрыть'
  exit 1
}   # progress bars of Test-NetConnection & co shifted the output lines
$Hub = '10.70.0.3'
$WgPrefix = '10.70.0.'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Нужны права администратора: сейчас Windows спросит разрешение.'
  Start-Process -FilePath $f -Verb RunAs
  exit
}

$logDir = Join-Path $env:ProgramData 'ACS'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
try { Start-Transcript -Path (Join-Path $logDir 'acs-start.log') -Append | Out-Null } catch {}

function Ok($t) { Write-Host ('  [ok] ' + $t) -ForegroundColor Green }
function Warn($t) { Write-Host ('  [!]  ' + $t) -ForegroundColor Yellow }
function Bad($t) { Write-Host ('  [x]  ' + $t) -ForegroundColor Red }
function Step($t) { Write-Host ''; Write-Host $t -ForegroundColor Cyan }
$problems = 0

Write-Host 'ACS: стартовый пакет Windows-сервера' -ForegroundColor Cyan
Write-Host ('Компьютер: ' + $env:COMPUTERNAME + ' · ' + (Get-CimInstance Win32_OperatingSystem).Caption)

function To-U([string]$ip) { $b = ([Net.IPAddress]::Parse($ip)).GetAddressBytes(); [Array]::Reverse($b); return [uint64][BitConverter]::ToUInt32($b, 0) }
function To-Ip([uint64]$n) { $b = [BitConverter]::GetBytes([uint32]$n); [Array]::Reverse($b); return ([Net.IPAddress]::new($b)).ToString() }
# 4294967295, not 0xFFFFFFFF: Windows PowerShell reads that hex as Int32 -1, and [uint64](-1) throws
function Mask([int]$p) { return ([uint64]4294967295 -shl (32 - $p)) -band [uint64]4294967295 }

# 1. The HUB: through the WireGuard tunnel and directly in the local network
Step '1. Связь с HUB: туннель WireGuard и локальная сеть'
$all = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' })
$wg = @($all | Where-Object { $_.IPAddress -like ($WgPrefix + '*') })
$wgIp = $null; $wgOk = $false
if ($wg.Count -gt 0) {
  $wgIp = $wg[0].IPAddress
  $wgOk = (Test-NetConnection -ComputerName $Hub -Port 1795 -WarningAction SilentlyContinue).TcpTestSucceeded
  if ($wgOk) { Ok ('туннель: ' + $wgIp + ' → HUB ' + $Hub + ':1795 доступен') }
  else { Warn ('туннель: адрес ' + $wgIp + ' есть, но HUB ' + $Hub + ':1795 по нему не отвечает') }
} else { Warn 'туннеля WireGuard (10.70.0.x) нет' }
# the HUB in the local network: the only machine there that listens on 1795 (ACS agents' port)
$lanIp = $null; $hubLan = $null; $lanNets = @()
foreach ($a in @($all | Where-Object { $_.IPAddress -notlike ($WgPrefix + '*') })) {
  $p = [Math]::Max(24, [int]$a.PrefixLength)
  if ($p -gt 30) { continue }
  $base = (To-U $a.IPAddress) -band (Mask $p)
  $lanNets += ((To-Ip $base) + '/' + $p)
  if ($hubLan) { continue }
  $tries = @()
  for ($i = [uint64]1; $i -lt [uint64][Math]::Pow(2, 32 - $p) - 1; $i++) {
    $ip = To-Ip ($base + $i)
    if ($ip -eq $a.IPAddress) { continue }
    $c = New-Object Net.Sockets.TcpClient
    $tries += ,@($ip, $c, $c.ConnectAsync($ip, 1795))
  }
  Start-Sleep -Milliseconds 2000
  foreach ($t in $tries) {
    if (-not $hubLan -and $t[2].IsCompleted -and $t[2].Status -eq 'RanToCompletion') { $hubLan = $t[0]; $lanIp = $a.IPAddress }
    try { $t[1].Close() } catch {}
  }
}
if ($hubLan) { Ok ('локальная сеть: ' + $lanIp + ' → HUB ' + $hubLan + ':1795 доступен напрямую, без туннеля') }
elseif ($lanNets.Count) { Warn ('в локальной сети (' + ($lanNets -join ', ') + ') HUB на порту 1795 не найден') }
if (-not $wgOk -and -not $hubLan) { Bad 'HUB не доступен ни по туннелю, ни по локальной сети: агенту некуда слать показания'; $problems++ }
$HubFrom = @($Hub)
if ($hubLan) { $HubFrom += $hubLan }

# 2. OpenSSH Server
Step '2. OpenSSH Server (через него HUB ставит агент)'
$fresh = $false
$svc = Get-Service -Name sshd -ErrorAction SilentlyContinue
if (-not $svc) {
  $fresh = $true
  try {
    $cap = Get-WindowsCapability -Online -ErrorAction Stop | Where-Object { $_.Name -like 'OpenSSH.Server*' } | Select-Object -First 1
    if ($cap) {
      Write-Host '  ставлю компонент Windows OpenSSH.Server (может занять несколько минут)…'
      Add-WindowsCapability -Online -Name $cap.Name | Out-Null
    }
  } catch { Warn ('компонент Windows не поставился: ' + $_.Exception.Message) }
  $svc = Get-Service -Name sshd -ErrorAction SilentlyContinue
}
if (-not $svc) {
  try {
    Write-Host '  беру официальный установщик Win32-OpenSSH с GitHub…'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases/latest' -Headers @{ 'User-Agent' = 'ACS' }
    $asset = $rel.assets | Where-Object { $_.name -match '^OpenSSH-Win64-v[0-9.]+\.msi$' } | Select-Object -First 1
    if (-not $asset) { throw 'в последнем выпуске нет OpenSSH-Win64-*.msi' }
    $msi = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $msi -UseBasicParsing
    $p = Start-Process -FilePath msiexec.exe -ArgumentList @('/i', ('"' + $msi + '"'), '/qn', '/norestart') -Wait -PassThru
    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw ('msiexec код ' + $p.ExitCode) }
  } catch { Warn ('установщик с GitHub не сработал: ' + $_.Exception.Message) }
  $svc = Get-Service -Name sshd -ErrorAction SilentlyContinue
}
if ($svc) {
  Set-Service -Name sshd -StartupType Automatic
  if ($svc.Status -ne 'Running') { Start-Service -Name sshd }
  Ok ('sshd запущен и стартует вместе с Windows' + ($(if ($fresh) { ' (установлен сейчас)' } else { '' })))
} else {
  Bad 'OpenSSH Server поставить не удалось. Скачайте OpenSSH-Win64-*.msi с https://github.com/PowerShell/Win32-OpenSSH/releases на этот сервер, установите и запустите пакет ещё раз.'
  $problems++
}

# 3. Firewall: SSH and ping for the HUB only (its tunnel and local addresses)
Step '3. Брандмауэр: SSH и ping только для HUB'
foreach ($r in @(
  @{ Name = 'ACS-HUB-SSH'; Display = 'ACS: SSH для HUB'; Protocol = 'TCP'; Port = '22' },
  @{ Name = 'ACS-HUB-Ping'; Display = 'ACS: ping от HUB'; Protocol = 'ICMPv4'; Port = $null })) {
  Get-NetFirewallRule -Name $r.Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $a = @{ Name = $r.Name; DisplayName = $r.Display; Direction = 'Inbound'; Action = 'Allow'; Protocol = $r.Protocol; RemoteAddress = $HubFrom; Profile = 'Any' }
  if ($r.Port) { $a.LocalPort = $r.Port } else { $a.IcmpType = 8 }
  New-NetFirewallRule @a | Out-Null
}
Ok ('разрешено с ' + ($HubFrom -join ', ') + ': 22/tcp и ping (любой тип сети)')
$listen = @(Get-NetTCPConnection -LocalPort 22 -State Listen -ErrorAction SilentlyContinue)
if ($listen.Count) { Ok ('sshd слушает: ' + (($listen | ForEach-Object { $_.LocalAddress }) -join ', ') + ':22') }
else { Bad 'на порту 22 никто не слушает: служба sshd не запустилась'; $problems++ }
$def = Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue
if ($def -and $fresh) {
  Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -RemoteAddress $HubFrom
  Ok 'стандартное правило OpenSSH сужено до HUB (SSH был поставлен сейчас)'
} elseif ($def -and $def.Enabled -eq 'True') {
  Warn 'стандартное правило OpenSSH-Server-In-TCP открывает SSH для всех сетей; его не трогаю — оно было до пакета'
}

# 4. Account for the HUB
Step '4. Учётная запись, под которой HUB войдёт'
$user = $env:USERNAME
$ans = Read-Host 'Создать отдельную учётную запись администратора «acshub» для HUB? [Д/н]'
if ($ans -eq '' -or $ans -match '^(д|y|да|yes)') {
  try {
    $p1 = Read-Host 'Пароль для acshub' -AsSecureString
    $p2 = Read-Host 'Ещё раз' -AsSecureString
    $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($p1); $b2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($p2)
    $same = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b1) -ceq [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b2)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b2)
    if (-not $same) { throw 'пароли не совпали' }
    $existing = Get-LocalUser -Name 'acshub' -ErrorAction SilentlyContinue
    if ($existing) { $existing | Set-LocalUser -Password $p1 -PasswordNeverExpires $true; Enable-LocalUser -Name 'acshub' }
    else { New-LocalUser -Name 'acshub' -Password $p1 -PasswordNeverExpires -AccountNeverExpires -Description 'ACS HUB: агент и вентиляторы' | Out-Null }
    $adm = Get-LocalGroup -SID 'S-1-5-32-544'
    if (-not (Get-LocalGroupMember -Group $adm -Member 'acshub' -ErrorAction SilentlyContinue)) { Add-LocalGroupMember -Group $adm -Member 'acshub' }
    $user = 'acshub'
    Ok 'учётная запись acshub готова (администратор, пароль не истекает)'
  } catch { Warn ('acshub не создана: ' + $_.Exception.Message + '. Используйте свою учётную запись администратора.') }
} else { Ok ('HUB войдёт под ' + $user + ' (нужны права администратора)') }

# 5. IPMI driver (fans from inside Windows)
Step '5. Драйвер IPMI (вентиляторы изнутри Windows)'
$ipmi = $null
try { $ipmi = Get-CimInstance -Namespace 'root\wmi' -ClassName 'Microsoft_IPMI' -ErrorAction Stop | Select-Object -First 1 } catch {}
if ($ipmi) { Ok 'драйвер IPMI Windows есть: служба «ACS Fan» увидит BMC изнутри' }
else { Warn 'драйвера IPMI Windows нет: вентиляторы — только просмотр или через «Подключить BMC» на сайте' }

# Summary
Step 'Готово. Дальше на сайте ACS (суперадминистратор):'
Write-Host '  «Нагрузка» → «ПК в шкафах и лаборатории» → «+ Подключить ПК»:'
Write-Host ('    Название:     ' + $env:COMPUTERNAME)
Write-Host ('    Адрес:        ' + $(if ($hubLan) { $lanIp + '   (локальная сеть, напрямую)' } elseif ($wgIp) { $wgIp + '   (туннель WireGuard)' } else { 'адрес этого сервера' }))
Write-Host  '    SSH-порт:     22'
Write-Host ('    Пользователь: ' + $user)
Write-Host  '    Пароль:       пароль этой учётной записи (нужен один раз, HUB его не хранит)'
Write-Host  '    Где стоит:    Шкаф'
Write-Host  '  HUB сам поставит ключ, агент, «ACS Fan» и «ACS Update»; дальше сервер обновляется вместе со всеми.'
if ($problems) { Write-Host ''; Bad ('проблем: ' + $problems + ' — их нужно исправить до «Подключить ПК».') }
try { Stop-Transcript | Out-Null } catch {}
Write-Host ''
Read-Host 'Нажмите Enter, чтобы закрыть'
