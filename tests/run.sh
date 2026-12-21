#!/bin/bash
# Alle Tests (oder die genannten) gegen die App im Repo laufen lassen: ./tests/run.sh [archivtest tagtest …]
cd "$(dirname "$0")"
PORT=${PORT:-8123}
if ! curl -s -o /dev/null "http://localhost:$PORT/"; then
  (cd .. && setsid nohup python3 -m http.server "$PORT" >/dev/null 2>&1 &)
  sleep 1
fi
export BASE="http://localhost:$PORT/"
tests=("$@"); [ ${#tests[@]} -eq 0 ] && tests=($(ls *test.js | sed 's/\.js$//'))
fail=0
for t in "${tests[@]}"; do
  if timeout 600 node "$t.js" > "out/$t.log" 2>&1; then echo "ok    $t"; else echo "FEHLER $t (siehe tests/out/$t.log)"; tail -3 "out/$t.log"; fail=1; fi
done
exit $fail
