#!/usr/bin/env bash
set -euo pipefail

GW="${GW:-http://127.0.0.1:8080}"
NODE="${NODE:-$HOME/.nvm/versions/node/v24.15.0/bin/node}"
GOA="22222222-2222-4222-8222-222222222101"
GOA_ROOM="33333333-3333-4333-8333-333333333101"

login_guest() {
  local json
  json=$(curl -sf -X POST "$GW/api/v1/auth/login" -H "Content-Type: application/json" -d '{"email":"guest@staywise.local","password":"StayWise123!"}')
  G_TOK=$("$NODE" -e 'console.log(JSON.parse(process.argv[1]).accessToken)' "$json")
  G_REF=$("$NODE" -e 'console.log(JSON.parse(process.argv[1]).refreshToken)' "$json")
}

logout_guest() {
  curl -sf -o /dev/null -X POST "$GW/api/v1/auth/logout" -H "Content-Type: application/json" -d "{\"refreshToken\":\"$G_REF\"}" || true
}

lab_capture_timeout() {
  login_guest
  local idem="lab-tmo-$(date +%s)"
  local body='{"hotelId":"'"$GOA"'","roomTypeId":"'"$GOA_ROOM"'","checkIn":"2027-02-15","checkOut":"2027-02-17","rooms":1,"adults":2,"paymentToken":"tok_capture_timeout"}'
  local res
  res=$(curl -sf -X POST "$GW/api/v1/bookings" -H "Authorization: Bearer $G_TOK" -H "Content-Type: application/json" -H "Idempotency-Key: $idem" -d "$body")
  "$NODE" -e 'const d=JSON.parse(process.argv[1]); console.log("Booking:", d.booking.id, "status:", d.booking.status);' "$res"
  logout_guest
}

lab_last_room() {
  login_guest
  local target_in="2027-03-10"
  local target_out="2027-03-11"
  local m1_json m1_tok m1_ref
  m1_json=$(curl -sf -X POST "$GW/api/v1/auth/login" -H "Content-Type: application/json" -d '{"email":"manager1@staywise.local","password":"StayWise123!"}')
  m1_tok=$("$NODE" -e 'console.log(JSON.parse(process.argv[1]).accessToken)' "$m1_json")
  m1_ref=$("$NODE" -e 'console.log(JSON.parse(process.argv[1]).refreshToken)' "$m1_json")
  curl -sf -X PUT "$GW/api/v1/hotels/$GOA/room-types/$GOA_ROOM/inventory" -H "Authorization: Bearer $m1_tok" -H "Content-Type: application/json" -d '{"from":"'"$target_in"'","to":"'"$target_out"'","totalQuantity":1}' >/dev/null

  local tmpdir
  tmpdir=$(mktemp -d)
  for i in 1 2 3 4 5; do
    (
      curl -s -o /dev/null -w "%{http_code}\n" -X POST "$GW/api/v1/bookings" \
        -H "Authorization: Bearer $G_TOK" -H "Content-Type: application/json" \
        -H "Idempotency-Key: lab-last-${i}-$(date +%s%N)" \
        -d '{"hotelId":"'"$GOA"'","roomTypeId":"'"$GOA_ROOM"'","checkIn":"'"$target_in"'","checkOut":"'"$target_out"'","rooms":1,"adults":2,"paymentToken":"tok_ok"}' \
        > "$tmpdir/$i.code"
    ) &
  done
  wait
  local confirmed failed
  confirmed=$(grep -l '^201$' "$tmpdir"/*.code 2>/dev/null | wc -l)
  failed=$(grep -l '^422$' "$tmpdir"/*.code 2>/dev/null | wc -l)
  rm -rf "$tmpdir"
  echo "Last-room contention result: confirmed=$confirmed failed=$failed (expected 1 / 4)"

  curl -sf -o /dev/null -X POST "$GW/api/v1/auth/logout" -H "Content-Type: application/json" -d "{\"refreshToken\":\"$m1_ref\"}" || true
  logout_guest
  [ "$confirmed" = "1" ] && [ "$failed" = "4" ]
}

case "${1:-}" in
  capture-timeout) lab_capture_timeout ;;
  last-room) lab_last_room ;;
  *) echo "Usage: $0 {capture-timeout|last-room}" ; exit 1 ;;
esac
