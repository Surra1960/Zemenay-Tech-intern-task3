import express from "express";
import workflowRoutes from "./routes/workflowRoutes.js";
import { stopAllPreviews } from "../engine/runner/projectRunner.js";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "127.0.0.1";

app.use(express.json({ limit: "10mb" }));
app.use("/api", workflowRoutes);

app.use((err, _req, res, _next) => {
  const status = err.statusCode || 500;
  res.status(status).json({
    error: err.message || "Internal server error.",
  });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`Backend running at http://${HOST}:${PORT}`);
});

function shutdown() {
  stopAllPreviews();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
