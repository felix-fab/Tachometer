#!/bin/bash
# Tachometer Kiosk-Skript für den Raspberry Pi
# Startet Chromium im Vollbild-/Kiosk-Modus und blendet den Cursor aus.
# Aufruf: dieser Pfad wird in der Autostart-Desktop-Datei oder als systemd-Service referenziert.

export DISPLAY=:0

DASHBOARD_URL="${1:-http://localhost:3001/}"

# Signal für die Web-App: im Kiosk-Modus den Mauszeiger über CSS ausblenden.
# Die App erkennt das und blendet den Cursor zuverlässig aus (unabhängig von
# Chromium/unclutter, die den Cursor bis zum ersten Klick sichtbar lassen).
case "$DASHBOARD_URL" in
  *\?*) DASHBOARD_URL="${DASHBOARD_URL}&kiosk=1" ;;
  *)    DASHBOARD_URL="${DASHBOARD_URL}?kiosk=1" ;;
esac

# Cursor ausblenden. Bevorzugt unclutter-xfixes (startet ausgeblendet und
# zeigt den Cursor nur bei echter Mausbewegung – zuverlässig im Kiosk).
# Fallback: klassisches unclutter mit Idle-Zeit 0 (sofort ausblenden).
if command -v unclutter-xfixes >/dev/null 2>&1; then
  unclutter-xfixes --start-hidden --timeout 0 &
elif command -v unclutter >/dev/null 2>&1; then
  unclutter -idle 0 -root &
else
  echo "Warnung: Weder unclutter-xfixes noch unclutter gefunden."
fi

# Chromium übernimmt "cursor: none" (siehe ?kiosk=1) erst beim ersten
# Maus-Ereignis – bis dahin bleibt der Zeiger sichtbar, bis man den Touchscreen
# berührt. Deshalb den Zeiger nach dem Laden der Seite per Software minimal
# bewegen (1 px hin und zurück). Unterstützt X11 (xdotool) und Wayland/labwc
# (wlrctl, alternativ ydotool).
nudge_pointer() {
  if [ -n "$WAYLAND_DISPLAY" ]; then
    if command -v wlrctl >/dev/null 2>&1; then
      wlrctl pointer move 1 0 && wlrctl pointer move -1 0
      return
    elif command -v ydotool >/dev/null 2>&1; then
      ydotool mousemove -x 1 -y 0 && ydotool mousemove -x -1 -y 0
      return
    fi
  fi
  if command -v xdotool >/dev/null 2>&1; then
    xdotool mousemove_relative -- 1 0 && xdotool mousemove_relative -- -1 0
    return
  fi
  echo "Warnung: Weder wlrctl/ydotool (Wayland) noch xdotool (X11) gefunden – Cursor bleibt bis zur ersten Berührung sichtbar."
}

# Nach dem Chromium-Start mehrfach anstoßen, falls die Seite länger lädt.
hide_cursor_after_start() {
  for delay in 4 4 6 10; do
    sleep "$delay"
    nudge_pointer >/dev/null 2>&1 || true
  done
}

# Kurz warten, bis der Desktop/Display bereit ist
sleep 8

# Warten, bis der Tachometer-Server antwortet. Sonst zeigt Chromium nach dem
# Boot eine leere Seite und lädt nicht von selbst neu.
HEALTH_URL="http://localhost:3001/api/health"
for i in $(seq 1 120); do
  if curl -sf "$HEALTH_URL" > /dev/null 2>&1; then
    echo "Server erreichbar nach ${i}s."
    break
  fi
  if [ "$i" -eq 120 ]; then
    echo "Warnung: Server nach 120s nicht erreichbar – starte Chromium trotzdem."
  fi
  sleep 1
done

# Chromium im Kiosk-Modus starten; bei Absturz automatisch neu starten
while true; do
  hide_cursor_after_start &
  /usr/bin/chromium \
    --kiosk \
    --noerrdialogs \
    --password-store=basic \
    --disable-infobars \
    --disable-session-crashed-bubble \
    --check-for-update-interval=31536000 \
    --touch-events=enabled \
    --enable-pinch \
    --overscroll-history-navigation=0 \
    "$DASHBOARD_URL"
  echo "Chromium beendet, Neustart in 5s..."
  sleep 5
done
