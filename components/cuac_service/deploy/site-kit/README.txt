acs-cuac site kit - cutover to acs-cuac-service and AZ motion, in guarded steps
==============================================================================

Contents
  site.env             site addresses (copy site.env.example and fill in)
  release/             the service release this kit installs (package only)
  0-update.sh          controller PC: install that release (same Python, same config)
  1-config.sh          controller PC: write the read-only configuration, rehearse
  2-capture.sh         controller PC: record the legacy controller at rest, check
  3-cutover.sh         controller PC: switch (only after 2-capture.sh said GO)
  4-capture-motion.sh  controller PC: record serial + TCP of the LEGACY controller
                       during a jog (optional; run before 3-cutover.sh)
  5-motion-test.sh     controller PC: supervised first motion of AZ, low speed
  6-motion-on.sh       controller PC: let the ACS HUB move AZ (only after a PASS)
  7-motion-off.sh      controller PC: back to read-only
  8-jog.sh             controller PC: direct hand-set motion, percent and seconds
  hub-repoint.py       ACS HUB: point the Mover at the controller address
  hub-faults.py        ACS HUB: fault names of the drives for the ACS web page
  pun9_errors.json     the list hub-faults.py installs (from uss/faults.py)
  uss-tap              static recorder used by the capture scripts (tools/uss_tap.c)
  check_capture.py     the go / no-go check (tools/check_capture.py)
  pair_capture.py      serial <-> TCP pairing report (tools/pair_capture.py)

Controller PC (acs-cuac already installed and the legacy backup taken):
  sudo sh 0-update.sh         -> installs the release of this kit, self-test
  sudo sh 1-config.sh
  sudo sh 2-capture.sh        -> must end with  VERDICT: GO
  sudo sh 3-cutover.sh        -> refuses without a fresh GO for this configuration;
                                 rolls back by itself if a drive stays in fault

ACS HUB:
  sudo python3 hub-repoint.py --dry-run
  sudo python3 hub-repoint.py
  then restart the HUB

Motion (controller PC, somebody at the emergency stop):
  sudo sh 5-motion-test.sh    -> asks a name and the phrase; AZ only, 10 %, 2 s
                                 there and back; must end with  VERDICT: PASS
  sudo sh 6-motion-on.sh      -> ACS may move AZ; EL stays locked
  sudo sh 7-motion-off.sh     -> read-only again
  sudo sh 8-jog.sh 20 5       -> AZ 20 % for 5 s from this console; -20 the other way

Fault names on the ACS web page (ACS HUB):
  sudo python3 hub-faults.py --dry-run
  sudo python3 hub-faults.py --restart

Drives:
  sudo /home/tc/acs-cuac/bin/acs-cuacctl status         -> what each drive reports,
                                                           faults by name
  sudo /home/tc/acs-cuac/bin/acs-cuac faults 1910       -> what a fault number means
  sudo /home/tc/acs-cuac/bin/acs-cuacctl reset-faults   -> send the start-up words
                                                           again to drives in fault

Back to the legacy controller at any time (controller PC):
  sudo /home/tc/acs-cuac/bin/acs-cuacctl rollback
  if that does not run:  sudo sh /home/tc/acs-cuac/bin/legacy-on.sh

Steps 0-4 enable no motion.  The capture scripts only observe the running
legacy controller; they open neither the serial line nor a TCP connection.
The run telegram (0x047F + set-point) has never been seen on this installation:
5-motion-test.sh is the first time it is sent, and says so before it asks.

Build the kit:  deploy/site-kit/build_kit.sh <site.env> <output.tar.gz>
