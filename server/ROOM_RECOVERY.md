# Optional room recovery

Run a single web process. Each running server owns its rooms and Socket.IO connections in memory. Redis stores short-lived recovery copies. Multiple web processes would require separate coordination for writes and broadcasts.

With no `REDISCLOUD_URL`, gameplay uses memory alone. Heroku's Redis Cloud add-on supplies this URL. For local testing, set it to a dedicated Redis database in `server/.env`. Use `rediss://` when the service supports TLS.

Set a strong, stable `ROOM_BACKUP_SECRET` in the server environment. If omitted, the server uses the configured `SESSION_SECRET` or, as a last fallback, `HOST_GAME_PASSWORD`. Changing the effective secret makes old snapshots unreadable. The server compresses and encrypts each room with AES-256-GCM before writing it. This protects room contents but does not encrypt Redis authentication or key names on a non-TLS connection.

## Behavior during a release

- Changes, including private autosaves, trigger background writes. Connected rooms refresh every minute. Empty rooms keep their existing 30-minute expiration across restarts.
- On SIGTERM the server attempts a final save. A successful final save lets the next server compensate active deadlines and Answer Key guess times for deployment downtime.
- On startup the server waits up to two seconds for recovery, then continues serving. It restores compatible, unexpired snapshots and discards old socket connections. Players reconnect with their saved tokens.
- Redis failures leave active games in memory. When Redis reconnects, live games take precedence over saved copies. A restart during an outage can lose progress since the last successful backup. A hard stop cannot reliably pause timers.
- Look for `Redis room recovery ready`, `Room backups unavailable`, and `Room backups resumed` in server logs. If the backup format changes incompatibly, bump the version in the Redis key prefix before deploying.
