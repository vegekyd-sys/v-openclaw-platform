// The Shanghai machine's Amap relay (impl/relay.mjs), on its loopback only; V reaches it through
// SSH tunnels. One service for text V and voice V. AMAP_RELAY_PORT: the port (default 26497).
// It logs one line when it starts and nothing about any request.
import { createRelayServer } from "../impl/relay.mjs";

const port = Number(process.env.AMAP_RELAY_PORT ?? 26497);
const server = createRelayServer();
server.listen(port, "127.0.0.1", () => console.log(`amap relay on 127.0.0.1:${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
