"""What the drive fault numbers mean.

Reply word PZD3 of each drive carries the number of the active fault (0: none).
The legacy controller passes it on unchanged in words 12 (AZ) and 13 (EL) of
the 60-byte state, and so does this service.  This module only *names* the
number: it never changes what is sent to a drive or to a client.

The drives answer with SINAMICS firmware-4 numbering (``1910`` was seen live on
both drives: F01910).  Numbers below 1000 belong to the older firmware-3
numbering (CU240S); they are listed too, marked as such, in case a drive of
that generation is ever fitted.

``basis`` of an entry says how far it can be trusted:

``live``     seen on this installation, cause and cure confirmed there
``checked``  title cross-checked against a published fault list on 2026-10-11
``manual``   from the SINAMICS G120 List Manual (CU240B-2 / CU240E-2), not
             re-checked; confirm in the manual of the fitted control unit
``old``      firmware-3 numbering (CU240S list)

A number that is not in the table is reported as unknown together with the
family its range belongs to.  Nothing is guessed.
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional, Tuple

#: number -> (title as Siemens words it, what it means and what to do (RU), basis)
_T = Tuple[str, str, str]

FAULTS: Dict[int, _T] = {
    # --- control unit, system -------------------------------------------------
    1000: ("Internal software error",
           "Внутренняя ошибка ПО блока управления. Снять и подать питание привода; при повторе - прошивка или замена CU.", "manual"),
    1001: ("FloatingPoint exception",
           "Внутренняя ошибка вычислений в блоке управления. Снять и подать питание; при повторе - сервис.", "manual"),
    1002: ("Internal software error",
           "Внутренняя ошибка ПО блока управления. Снять и подать питание; при повторе - сервис.", "manual"),
    1003: ("Acknowledgment delay when accessing the memory",
           "Блок управления не дождался ответа памяти. Снять и подать питание; при повторе - замена CU.", "manual"),
    1015: ("Internal software error",
           "Внутренняя ошибка ПО блока управления. Снять и подать питание; при повторе - сервис.", "manual"),
    1018: ("Booting has been interrupted several times",
           "Загрузка привода несколько раз прерывалась; привод стартовал с заводскими настройками. "
           "Проверить питание 24 В, заново загрузить параметры.", "manual"),
    1023: ("Software timeout (internal)",
           "Внутренний тайм-аут ПО. Снять и подать питание; при повторе - сервис.", "manual"),
    1030: ("Sign-of-life failure for master control",
           "Пропала связь с ПК/панелью, которая держала управление приводом (режим master control). "
           "Вернуть управление на шину, проверить кабель сервисного ПК.", "manual"),
    1033: ("Units changeover: reference parameter value invalid",
           "Неверное опорное значение при смене единиц. Ошибка параметрирования, а не механики.", "manual"),
    1034: ("Units changeover: calculation of parameter values after reference value change unsuccessful",
           "Пересчёт параметров после смены опорного значения не удался. Ошибка параметрирования.", "manual"),
    1040: ("Save parameter settings and carry out a POWER ON",
           "Параметры изменены так, что нужно сохранить их и перезапустить привод по питанию.", "manual"),
    1042: ("Parameter error during project download",
           "Ошибка параметра при загрузке проекта в привод. Повторить загрузку исправленного проекта.", "manual"),
    1043: ("Fatal error at project download",
           "Критическая ошибка при загрузке проекта. Повторить загрузку; при повторе - заводской сброс.", "manual"),
    1044: ("CU: Descriptive data error",
           "Ошибка описательных данных в памяти блока управления. Снять и подать питание; замена карты/CU.", "manual"),
    1054: ("CU: System limit exceeded",
           "Блок управления перегружен по вычислениям. Снять лишние функции, увеличить такты.", "manual"),
    1068: ("CU: Data memory memory overflow",
           "Переполнение памяти данных блока управления. Снять лишние функции.", "manual"),
    1105: ("CU: Insufficient memory",
           "Не хватает памяти блока управления. Снять лишние функции/наборы данных.", "manual"),
    1107: ("CU: Data save in the non-volatile memory unsuccessful",
           "Сохранение параметров в энергонезависимую память не удалось. Повторить сохранение, проверить карту.", "manual"),
    1112: ("CU: Power unit not permissible",
           "Силовой модуль не подходит к этому блоку управления.", "manual"),
    1120: ("Terminal initialization has failed",
           "Ошибка инициализации клемм блока управления. Снять и подать питание; при повторе - замена CU.", "manual"),
    1122: ("Frequency at the measuring probe input too high",
           "Слишком высокая частота на входе измерительного щупа. Проверить сигнал на входе.", "manual"),
    1205: ("CU: Time slice overflow",
           "Блок управления не успевает считать за такт. Снять лишние функции.", "manual"),
    1250: ("CU: CU-EEPROM incorrect read-only data",
           "Повреждены заводские данные в памяти блока управления. Замена CU.", "manual"),
    1512: ("BICO: No scaling available",
           "Нет масштаба для соединения сигналов (BICO). Ошибка параметрирования.", "manual"),
    # --- safety ----------------------------------------------------------------
    1600: ("SI P1 (CU): STOP A initiated",
           "Функция безопасности остановила привод (STOP A / STO). Проверить цепь аварийного останова, "
           "оба канала STO; квитировать после устранения.", "manual"),
    1611: ("SI P1 (CU): Defect in a monitoring channel",
           "Расхождение двух каналов безопасности. Проверить оба канала STO (одновременность), проводку.", "manual"),
    1625: ("SI P1 (CU): Sign-of-life error in safety data",
           "Сбой обмена данными безопасности внутри привода. Снять и подать питание; помехи/ЭМС.", "manual"),
    1650: ("SI P1 (CU): Acceptance test required",
           "После изменения параметров безопасности нужен приёмочный тест и перезапуск по питанию.", "manual"),
    1659: ("SI P1 (CU): Write request for parameter rejected",
           "Запись параметра безопасности отклонена. Ошибка параметрирования.", "manual"),
    1662: ("Error internal communications",
           "Внутренняя ошибка связи модулей привода. Снять и подать питание; при повторе - сервис.", "manual"),
    # --- field bus ---------------------------------------------------------------
    1910: ("Fieldbus: setpoint timeout",
           "Привод перестал получать телеграммы по шине (USS) дольше контрольного времени. Так бывает, когда "
           "контроллер не опрашивает приводы: при перезапуске или переключении контроллера, при обрыве RS-485. "
           "Снимается стартовой последовательностью контроллера (0x0000, затем 0x0480) - сервис делает это сам "
           "при запуске. Если держится при работающем сервисе - проверить кабель RS-485 и адрес привода.", "live"),
    # --- drive / motor -----------------------------------------------------------
    7011: ("Motor overtemperature",
           "Перегрев двигателя (датчик или тепловая модель). Дать остыть; проверить вентилятор двигателя, "
           "нагрузку, заедание механики, датчик температуры.", "checked"),
    7016: ("Motor temperature sensor fault",
           "Неисправен датчик температуры двигателя (обрыв или короткое замыкание). Проверить провода датчика.", "manual"),
    7080: ("Incorrect control parameter",
           "Неверные параметры регулятора. Ошибка параметрирования привода.", "manual"),
    7082: ("Macro: Execution not possible",
           "Макрос параметрирования не выполнен. Ошибка наладки, а не механики.", "manual"),
    7083: ("Macro: ACX file not found",
           "Файл макроса не найден. Ошибка наладки.", "manual"),
    7084: ("Macro: Condition for WaitUntil not fulfilled",
           "Макрос не дождался условия. Ошибка наладки.", "manual"),
    7086: ("Units changeover: Parameter limit violation due to reference value change",
           "После смены опорного значения параметр вышел за пределы. Ошибка параметрирования.", "manual"),
    7088: ("Units changeover: Parameter limit violation due to units changeover",
           "После смены единиц параметр вышел за пределы. Ошибка параметрирования.", "manual"),
    7220: ("Master control by PLC missing",
           "Во время работы пропал бит 'управление от контроллера' (бит 10 управляющего слова). "
           "Все рабочие слова сервиса (0x0480, 0x047E, 0x047F) этот бит содержат; появление этой ошибки "
           "значит, что приводу пришло чужое или искажённое слово - прислать журнал serial-*.jsonl.", "manual"),
    7300: ("Line contactor feedback signal missing",
           "Нет сигнала обратной связи сетевого контактора. Проверить контактор и его блок-контакт.", "manual"),
    7320: ("Automatic restart interrupted",
           "Автоматический перезапуск не удался за заданное число попыток. Смотреть исходную причину.", "manual"),
    7330: ("Flying restart: Measured search current too low",
           "Подхват на ходу: ток поиска слишком мал. Проверить подключение двигателя.", "manual"),
    7331: ("Flying restart: Function not supported",
           "Подхват на ходу в этом режиме не поддерживается. Ошибка параметрирования.", "manual"),
    7410: ("Current controller output limited",
           "Выход регулятора тока в ограничении. Проверить подключение двигателя, данные двигателя, напряжение сети.", "manual"),
    7426: ("Technology controller actual value limited",
           "Сигнал обратной связи технологического регулятора в ограничении. Проверить датчик и пределы.", "manual"),
    7435: ("Setting the ramp-function generator for sensorless vector control",
           "Неверная настройка задатчика интенсивности для бездатчикового векторного режима.", "manual"),
    7800: ("No power unit present",
           "Блок управления не видит силовой модуль. Проверить посадку CU на силовой модуль, питание.", "manual"),
    7801: ("Motor overcurrent",
           "Ток двигателя выше предела. Заедание или перегруз механики, слишком резкий разгон, неверные данные "
           "двигателя, повреждение кабеля/обмотки. Проверить, что ось вращается свободно и тормоз отпускает.", "checked"),
    7802: ("Infeed or power unit not ready",
           "Силовая часть не вышла в готовность после команды включения. Проверить сетевое напряжение, "
           "контактор, время ожидания.", "manual"),
    7806: ("Regenerative power limit exceeded",
           "Превышена мощность рекуперации при торможении. Увеличить время торможения, проверить тормозной резистор.", "manual"),
    7807: ("Short-circuit detected",
           "Короткое замыкание на выходе привода. Не включать повторно: проверить кабель двигателя и обмотки мегомметром.", "manual"),
    7810: ("Power unit EEPROM without rated data",
           "В силовом модуле нет паспортных данных. Замена силового модуля.", "manual"),
    7860: ("External fault 1",
           "Внешняя авария 1: сработал внешний сигнал, заведённый на привод (блокировка, датчик, концевик, "
           "аварийная цепь). Найти, какое устройство разомкнуло цепь.", "checked"),
    7861: ("External fault 2",
           "Внешняя авария 2: сработал внешний сигнал, заведённый на привод. Найти источник в цепи блокировок.", "manual"),
    7862: ("External fault 3",
           "Внешняя авария 3: сработал внешний сигнал, заведённый на привод. Найти источник в цепи блокировок.", "manual"),
    7900: ("Motor blocked",
           "Двигатель не вращается при моменте на пределе: ось заклинило, упор/концевик, тормоз не отпустил, "
           "обледенение, слишком большой момент нагрузки. Проверить механику до повторного пуска.", "checked"),
    7901: ("Motor overspeed",
           "Скорость двигателя выше допустимой. Нагрузка тянет ось (ветер, неуравновешенность), неверные "
           "пределы скорости или данные двигателя.", "checked"),
    7902: ("Motor stalled",
           "Двигатель 'опрокинулся' (срыв): заедание, перегруз, тормоз не отпускает, неверные данные двигателя, "
           "обрыв фазы двигателя.", "checked"),
    7903: ("Motor speed deviation",
           "Скорость двигателя не следует за заданием. Перегруз или заедание механики, малый предел момента.", "manual"),
    7923: ("Torque/speed too low",
           "Момент ниже контрольной кривой нагрузки: обрыв передачи, ось отсоединена от двигателя.", "manual"),
    7924: ("Torque/speed too high",
           "Момент выше контрольной кривой нагрузки: заедание, перегруз механики.", "manual"),
    7925: ("Torque/speed out of tolerance",
           "Момент вне допуска контрольной кривой нагрузки. Проверить механику.", "manual"),
    7936: ("Load failure",
           "Потеря нагрузки: двигатель вращается без механики (муфта, ремень, редуктор).", "manual"),
    7950: ("Incorrect motor parameter",
           "Неверные данные двигателя в параметрах. Сверить с шильдиком.", "manual"),
    7983: ("Rotating measurement saturation characteristic",
           "Ошибка при измерении двигателя на вращении (характеристика насыщения). Этап наладки.", "manual"),
    7984: ("Speed controller optimization, moment of inertia",
           "Ошибка при автонастройке регулятора скорости (момент инерции). Этап наладки.", "manual"),
    7985: ("Speed controller optimization (oscillation test)",
           "Ошибка при автонастройке регулятора скорости (тест колебаний). Этап наладки.", "manual"),
    7986: ("Rotating measurement ramp-function generator",
           "Ошибка при измерении на вращении (задатчик интенсивности). Этап наладки.", "manual"),
    7988: ("Rotating measurement, no configuration selected",
           "Измерение на вращении запущено без выбранной конфигурации. Этап наладки.", "manual"),
    7990: ("Incorrect motor data identification",
           "Идентификация данных двигателя не удалась. Проверить подключение двигателя и данные шильдика.", "manual"),
    # --- I/O, other field buses ------------------------------------------------
    3505: ("Analog input wire breakage",
           "Обрыв цепи аналогового входа. Проверить провод датчика/задания.", "manual"),
    8010: ("CU: Analog-to-digital converter",
           "Неисправен АЦП блока управления. Снять и подать питание; при повторе - замена CU.", "manual"),
    8501: ("PROFINET: Setpoint timeout",
           "Тайм-аут задания по PROFINET. На этой установке шина USS, появляться не должна.", "checked"),
    8502: ("PROFINET: Monitoring time sign-of-life expired",
           "Истёк контроль жизни PROFINET. На этой установке шина USS, появляться не должна.", "manual"),
    8510: ("PROFINET: Send configuration data invalid",
           "Неверная конфигурация PROFINET. На этой установке шина USS, появляться не должна.", "manual"),
    8700: ("CAN: Communications error",
           "Ошибка связи CAN. На этой установке шина USS, появляться не должна.", "manual"),
    13100: ("Know-how protection: Copy protection error",
            "Защита от копирования: карта памяти или привод не те, для которых записан проект.", "manual"),
    # --- power module ------------------------------------------------------------
    30001: ("Power unit: Overcurrent",
            "Сверхток силового модуля. Короткое замыкание или замыкание на землю на выходе, заклинившая "
            "механика, слишком резкий разгон, неверные данные двигателя. Не пускать повторно, пока не "
            "проверены кабель и двигатель.", "checked"),
    30002: ("Power unit: DC link voltage overvoltage",
            "Перенапряжение в звене постоянного тока. Обычно при слишком быстром торможении или когда нагрузка "
            "тянет ось; также неисправный тормозной резистор, высокое напряжение сети.", "checked"),
    30003: ("Power unit: DC link voltage undervoltage",
            "Пониженное напряжение звена постоянного тока. Просадка или пропадание сети, отпал контактор, "
            "слабый контакт на вводе.", "checked"),
    30004: ("Power unit: Overtemperature heat sink AC inverter",
            "Перегрев радиатора инвертора. Забиты фильтры, не работает вентилятор, жарко в шкафу, длительный перегруз.", "checked"),
    30005: ("Power unit: Overload I2t",
            "Перегруз силового модуля по току во времени (I2t). Снизить нагрузку и цикл, проверить механику.", "manual"),
    30011: ("Power unit: Line phase failure in main circuit",
            "Пропала фаза сети на вводе. Проверить предохранители, автомат, затяжку клемм, все три фазы под нагрузкой.", "checked"),
    30012: ("Power unit: Temperature sensor heat sink wire breakage",
            "Обрыв датчика температуры радиатора. Замена силового модуля.", "manual"),
    30013: ("Power unit: Temperature sensor heat sink short-circuit",
            "Короткое замыкание датчика температуры радиатора. Замена силового модуля.", "manual"),
    30015: ("Power unit: Phase failure motor cable",
            "Обрыв фазы в кабеле двигателя. Проверить кабель, клеммы двигателя, контактор между приводом и двигателем.", "manual"),
    30017: ("Power unit: Hardware current limit has responded too often",
            "Аппаратное токоограничение срабатывает слишком часто. Перегруз, заедание, неверные данные двигателя.", "manual"),
    30021: ("Power unit: Ground fault",
            "Замыкание на землю на выходе привода. Проверить изоляцию кабеля и двигателя мегомметром (привод отключить).", "manual"),
    30022: ("Power unit: Monitoring U_ce",
            "Сработал контроль транзисторов (U_ce): короткое замыкание на выходе или неисправен силовой модуль.", "manual"),
    30024: ("Power unit: Overtemperature thermal model",
            "Перегрев силового модуля по тепловой модели. Грязный радиатор, слабый обдув, высокая нагрузка "
            "или частота ШИМ.", "checked"),
    30025: ("Power unit: Chip overtemperature",
            "Перегрев кристаллов силовых транзисторов. Перегруз, обдув, температура в шкафу.", "manual"),
    30027: ("Power unit: Precharging DC link time monitoring",
            "Звено постоянного тока не зарядилось за контрольное время. Низкое напряжение сети, пропала фаза, "
            "неисправность силового модуля.", "manual"),
    30035: ("Power unit: Air intake overtemperature",
            "Перегрев воздуха на входе силового модуля. Вентиляция и температура шкафа.", "manual"),
    30036: ("Power unit: Internal overtemperature",
            "Перегрев внутри силового модуля. Вентиляция и температура шкафа.", "manual"),
    30037: ("Power unit: Rectifier overtemperature",
            "Перегрев выпрямителя силового модуля. Вентиляция, перегруз, перекос фаз сети.", "manual"),
    30051: ("Power unit: Motor holding brake short circuit detected",
            "Короткое замыкание в цепи тормоза двигателя. Проверить катушку и провода тормоза.", "manual"),
    30052: ("EEPROM data error",
            "Ошибка данных в памяти силового модуля. Замена силового модуля.", "manual"),
    30059: ("Power unit: Internal fan faulty",
            "Неисправен внутренний вентилятор силового модуля. Заменить вентилятор.", "manual"),
    30071: ("No new actual values received from the Power Module",
            "Блок управления не получает данные от силового модуля. Посадка CU на силовой модуль, помехи; замена.", "manual"),
    30072: ("Setpoints can no longer be transferred to the Power Module",
            "Блок управления не может передать задания силовому модулю. Посадка CU, помехи; замена.", "manual"),
    30074: ("Communication error between the Control Unit and Power Module",
            "Ошибка связи блока управления с силовым модулем. Проверить посадку CU, питание 24 В; замена.", "manual"),
    30080: ("Power unit: Current increasing too quickly",
            "Ток нарастает слишком быстро: короткое замыкание на выходе, неверные данные двигателя.", "manual"),
    30081: ("Power unit: Switching operations too frequent",
            "Слишком частые включения силового модуля (зарядка звена). Дать остыть, не дёргать питание.", "manual"),
    30105: ("PU: Actual value sensing fault",
            "Неисправно измерение токов/напряжений в силовом модуле. Замена силового модуля.", "manual"),
    30600: ("SI P2: STOP A initiated",
            "Функция безопасности остановила привод (второй канал, STOP A / STO). Проверить аварийную цепь и оба канала STO.", "manual"),
    30662: ("Error in internal communications",
            "Внутренняя ошибка связи в силовом модуле. Снять и подать питание; при повторе - сервис.", "manual"),
    30664: ("Error while booting",
            "Ошибка загрузки силового модуля. Снять и подать питание; при повторе - сервис.", "manual"),
    30850: ("Power unit: Internal software error",
            "Внутренняя ошибка ПО силового модуля. Снять и подать питание; при повторе - замена.", "manual"),
    # --- encoder 1 ---------------------------------------------------------------
    31100: ("Encoder 1: Zero mark distance error",
            "Энкодер: неверное расстояние между нулевыми метками. Кабель, экран, помехи, сам энкодер.", "manual"),
    31101: ("Encoder 1: Zero mark failed",
            "Энкодер: пропала нулевая метка. Кабель, разъём, сам энкодер.", "manual"),
    31110: ("Encoder 1: Serial communications error",
            "Энкодер: ошибка последовательной связи. Кабель, разъём, экран, питание энкодера.", "manual"),
    31111: ("Encoder 1: Absolute encoder internal error",
            "Абсолютный энкодер сообщил о внутренней ошибке. Питание энкодера; замена энкодера.", "manual"),
    31112: ("Encoder 1: Error bit set in the serial protocol",
            "Энкодер выставил бит ошибки в протоколе. Питание и кабель энкодера; замена энкодера.", "manual"),
    31117: ("Encoder 1: Inversion error signals A/B/R",
            "Энкодер: сигналы A/B/R не инверсны друг другу. Обрыв жилы, разъём.", "manual"),
    31118: ("Encoder 1: Speed difference outside the tolerance range",
            "Энкодер: скачок скорости сверх допуска. Помехи, плохой контакт, проскальзывание муфты энкодера.", "manual"),
    31120: ("Encoder 1: Power supply voltage fault",
            "Энкодер: неисправно питание (низкое напряжение, перегруз). Кабель, короткое замыкание.", "manual"),
    31905: ("Encoder 1: Parameterization error",
            "Энкодер: ошибка параметрирования. Тип энкодера в параметрах не соответствует установленному.", "manual"),
}

#: Firmware-3 numbering (CU240S).  Not expected from these drives (they report 1910).
OLD_FAULTS: Dict[int, _T] = {
    1: ("Overcurrent", "Сверхток: короткое замыкание, перегруз, слишком резкий разгон.", "old"),
    2: ("Overvoltage", "Перенапряжение звена постоянного тока: слишком быстрое торможение, высокая сеть.", "old"),
    3: ("Undervoltage", "Пониженное напряжение: просадка или пропадание сети.", "old"),
    4: ("Inverter Over Temperature", "Перегрев преобразователя: вентилятор, фильтры, температура шкафа.", "old"),
    5: ("Inverter I2T", "Перегруз преобразователя по току во времени.", "old"),
    6: ("Chip temperature rise exceeds critical levels", "Перегрев кристаллов силовых транзисторов.", "old"),
    11: ("Motor Over Temperature", "Перегрев двигателя.", "old"),
    15: ("Motor temperature signal lost", "Потерян сигнал датчика температуры двигателя.", "old"),
    20: ("Mains Phase Missing", "Пропала фаза сети.", "old"),
    21: ("Earth fault", "Замыкание на землю.", "old"),
    22: ("Powerstack fault", "Неисправность силовой части.", "old"),
    23: ("Output phase fault", "Обрыв фазы на выходе (кабель двигателя).", "old"),
    41: ("Motor Data Identification Failure", "Идентификация данных двигателя не удалась.", "old"),
    51: ("Parameter EEPROM Fault", "Ошибка памяти параметров.", "old"),
    52: ("Power stack Fault", "Ошибка данных силовой части.", "old"),
    60: ("Asic Timeout", "Внутренний тайм-аут.", "old"),
    70: ("PLC setpoint fault", "Тайм-аут задания от контроллера.", "old"),
    71: ("USS setpoint fault", "Тайм-аут задания по USS: контроллер перестал опрашивать привод.", "old"),
    72: ("USS setpoint fault", "Тайм-аут задания по USS: контроллер перестал опрашивать привод.", "old"),
    80: ("AI lost Input Signal", "Потерян сигнал аналогового входа.", "old"),
    85: ("External Fault", "Внешняя авария: сработал внешний сигнал, заведённый на привод.", "old"),
    90: ("Encoder feedback loss", "Потерян сигнал энкодера.", "old"),
    100: ("Watchdog Reset", "Сброс по сторожевому таймеру.", "old"),
    101: ("Stack Overflow", "Внутренняя ошибка ПО.", "old"),
    453: ("Motor Stalled", "Двигатель 'опрокинулся' (срыв).", "old"),
}

#: (first, last, family) for numbers that are not in the table.
FAMILIES: Tuple[Tuple[int, int, str, str], ...] = (
    (1, 999, "old firmware-3 numbering", "старая нумерация (прошивка 3.x)"),
    (1000, 1599, "Control Unit / system", "блок управления, система"),
    (1600, 1799, "Safety Integrated (CU)", "функции безопасности (блок управления)"),
    (1800, 1899, "internal communication", "внутренняя связь"),
    (1900, 2999, "field bus / communication", "полевая шина, связь"),
    (3000, 3999, "inputs / outputs", "входы и выходы"),
    (5000, 5999, "power unit temperature", "температура силовой части"),
    (6000, 6999, "line supply", "сеть питания"),
    (7000, 7999, "drive / motor control", "привод, двигатель, регулирование"),
    (8000, 8999, "field bus (PROFINET, CAN)", "полевая шина (PROFINET, CAN)"),
    (13000, 13999, "know-how / copy protection", "защита проекта"),
    (30000, 30999, "Power Module", "силовой модуль"),
    (31000, 31999, "encoder 1", "энкодер 1"),
    (32000, 32999, "encoder 2", "энкодер 2"),
    (33000, 33999, "encoder 3", "энкодер 3"),
)

BASIS_TEXT = {
    "live": "seen on this installation",
    "checked": "title cross-checked against a published list",
    "manual": "from the SINAMICS G120 List Manual, not re-checked",
    "old": "firmware-3 numbering (CU240S)",
}


def fault_id(code: int) -> str:
    return "F%05d" % int(code)


def family(code: int) -> Optional[Tuple[str, str]]:
    for first, last, name, name_ru in FAMILIES:
        if first <= code <= last:
            return name, name_ru
    return None


def describe(code: Optional[int]) -> Optional[Dict[str, Any]]:
    """Name a fault number.  ``None``/0 -> ``None`` (no active fault)."""
    if code is None:
        return None
    code = int(code) & 0xFFFF
    if code == 0:
        return None
    entry = FAULTS.get(code) or OLD_FAULTS.get(code)
    fam = family(code)
    out: Dict[str, Any] = {"code": code, "id": fault_id(code), "known": entry is not None,
                           "family": fam[0] if fam else None}
    if entry is None:
        out["title"] = "unknown fault number"
        out["ru"] = ("Номер не из встроенного списка%s. Смотреть List Manual блока управления привода "
                     "и параметр r0947 на панели привода." % (" (семейство: %s)" % fam[1] if fam else ""))
        out["basis"] = None
        return out
    out["title"], out["ru"], out["basis"] = entry
    return out


def text(code: Optional[int]) -> str:
    """One line for logs and consoles (ASCII only)."""
    info = describe(code)
    if info is None:
        return "no fault"
    if not info["known"]:
        return "%s unknown fault number%s" % (info["id"], " (%s)" % info["family"] if info["family"] else "")
    return "%s %s" % (info["id"], info["title"])


def table() -> List[Dict[str, Any]]:
    """Every entry, in numeric order, firmware-4 numbering first."""
    return [describe(code) for code in list(sorted(FAULTS)) + list(sorted(OLD_FAULTS))]


def error_map() -> Dict[str, str]:
    """``{"1910": "F01910 ... - <what it means>"}`` - the file the ACS Mover reads
    (``diagnostics.error_map_path``, ``data/pun9_errors.json``) to describe the
    error code words of the 60-byte state on the web page."""
    return {str(row["code"]): "%s %s - %s" % (row["id"], row["title"], row["ru"]) for row in table()}


def markdown(rows: Optional[Iterable[Dict[str, Any]]] = None) -> str:
    lines = ["| Номер | Название (Siemens) | Что значит и что делать | Основание |", "|---|---|---|---|"]
    for row in (rows if rows is not None else table()):
        lines.append("| %s | %s | %s | %s |" % (row["id"], row["title"], row["ru"], row["basis"]))
    return "\n".join(lines) + "\n"
