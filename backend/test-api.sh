set -eu
cargo test --locked
cargo build --locked
"$CARGO_TARGET_DIR/debug/botmc-backend" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in $(seq 1 50); do
  if curl --noproxy '*' -fsS -H 'x-botmc-token: fixture' http://127.0.0.1:3017/ready; then break; fi
  kill -0 "$pid"
  sleep 0.2
done
url=http://127.0.0.1:3017
test "$(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' "$url/ready")" = 401
test "$(curl --noproxy '*' -fsS -H 'x-botmc-token: fixture' "$url/logs?date=2026-12-10&limit=3")" = '[]'
payload='{"id":"0123456789abcdef0123456789abcdef0123456789abcdef","actor":{"admin":true}}'
for method in POST DELETE; do
  curl --noproxy '*' -fsS -X "$method" -H 'content-type: application/json' -H 'x-botmc-token: fixture' --data "$payload" "$url/sessions"
done
echo 'API, autentikasi internal, sesi dan riwayat lulus'