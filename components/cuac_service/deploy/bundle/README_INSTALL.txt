acs-cuac-service B122 - bundle for a controller host without Python
===================================================================

Contents
  python/        CPython 3.12.3, statically linked (musl), x86-64.
                 Needs no libraries and no packages on the host.
  components/    the service (components/cuac_service)
  docs/          CUAC_*.md
  check-host.sh  prints host facts and runs the self-test.  Changes nothing.
  install.sh     installs service + Python.  Starts nothing.

Step 1 - check (safe, changes nothing, legacy CUAC keeps running)
  cd /tmp && tar xzf acs-cuac-b122-x86_64.tar.gz && cd acs-cuac-b122-x86_64
  sh check-host.sh 2>&1 | tee /tmp/check-host.txt

Step 2 - install            : see docs/CUAC_COMMISSIONING.md
Step 3 - cutover (read-only): see docs/CUAC_COMMISSIONING.md
Rollback                    : see docs/CUAC_ROLLBACK.md

Real drive motion is disabled by default and is NOT enabled by any step here.
Nothing in this bundle was tested on the real antenna.
