import http from "node:http";
import { attachSocketServer, createApp } from "./app.js";
import { env } from "./env.js";
import { InMemoryGameStore } from "./game/store.js";
import { startRoomRecovery } from "./game/roomRecovery.js";

const store = new InMemoryGameStore();
const recovery = await startRoomRecovery(store, env.redisCloudUrl, env.roomSecret);
const { app, setRoomUpdateListener } = createApp(store);
const server = http.createServer(app);

const { io, broadcastRoomState } = attachSocketServer(server, store);
setRoomUpdateListener((roomCode, event) => {
  broadcastRoomState(roomCode, event);
});

server.listen(env.port, () => {
  console.log(`Tier List Game server listening on port ${env.port}`);
});

if (recovery) {
  process.once("SIGTERM", async () => {
    // Stop accepting changes and capture the last live state before socket cleanup.
    const flush = recovery.stop();
    void io.close();
    await flush;
    process.exit(0);
  });
}
