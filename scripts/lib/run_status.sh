# shellcheck shell=bash
# Shared by scripts/backup.sh and scripts/restore-test.sh: each run leaves a small JSON file in $DATA_DIR/backups that
# the admin dashboard reads (GET /admin/backups), so a failing job shows up there and not only in the journal.

# `json_string <text>`: the text as a JSON string, on one line.
json_string() {
	local s="$1"
	s="${s//\\/\\\\}"
	s="${s//\"/\\\"}"
	s="${s//$'\n'/ }"
	s="${s//$'\t'/ }"
	s="${s//$'\r'/}"
	printf '"%s"' "$s"
}

# `write_run_status <file> <exit status> <message>`: world-readable (the API container runs as another user), so
# never put a secret in the message.
write_run_status() {
	local file="$1" status="$2" message="$3" ok=false
	(( status == 0 )) && ok=true
	printf '{"finished_at":"%s","ok":%s,"exit_code":%d,"message":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ok" "$status" \
		"$(json_string "$message")" > "$file.tmp"
	chmod 644 "$file.tmp"
	mv "$file.tmp" "$file"
}
