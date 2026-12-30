const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
dotenv.config();
const cookieParser = require("cookie-parser");
const jsonWebToken = require("jsonwebtoken");
const helmet = require("helmet");
const database = require("./config/database");
const Payment = require("./model/payment.model");
const { app, server, getIO } = require("./socket/index");
const client = require("./config/redis");
const { listen, shutdownServices } = require("./utils/serverLifecycle");
const { startAiPlanCron, stopAiPlanCron } = require("./service/aiPlanCron.service");
const {
  startMediaCleanupWorker,
  stopMediaCleanupWorker,
} = require("./service/mediaCleanupJob.service");
const {
  ensureCriticalDatabaseIndexes,
} = require("./service/databaseIndex.service");
const {
  validateAuthenticationConfig,
} = require("./service/authenticationConfig.service");
const {
  attachSocketRedisAdapter,
} = require("./service/socketRedisAdapter.service");
const {
  startPresenceCleanupWorker,
  stopPresenceCleanupWorker,
} = require("./service/presenceCleanupWorker.service");
const {
  startCallTimeoutWorker,
  stopCallTimeoutWorker,
} = require("./service/callTimeoutWorker.service");
const {
  startPushNotificationWorker,
  stopPushNotificationWorker,
} = require("./service/pushNotificationQueue.service");
const port = process.env.PORT;
const { setShuttingDown } = require("./service/healthCheck.service");
const {
  createRequestObservabilityMiddleware,
} = require("./middleware/requestObservability.middleware");
const {
  registerProcessFailureHandlers,
} = require("./service/processFailure.service");
const {
  validatePushNotificationConfig,
} = require("./service/pushNotification.service");

app.set("trust proxy", 1);

app.use(
  cors({
    origin: process.env.FE_URL,
    credentials: true,
  }),
);
app.use(express.json());

app.use(cookieParser());
app.use(helmet());
//Middleware này giống như một hệ thống nhật ký cho từng HTTP request. Nó giúp bạn biết request nào được gọi, mất bao lâu, trả về mã gì
app.use(createRequestObservabilityMiddleware());

let isShuttingDown = false;
let socketRedisAdapter = null;

async function shutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  setShuttingDown(true);

  console.log(`Shutting down server: ${signal}`);
  try {
    await stopAiPlanCron();
    await stopCallTimeoutWorker();
    await stopPushNotificationWorker();
    await stopPresenceCleanupWorker();
    await stopMediaCleanupWorker();
    await shutdownServices({
      io: getIO(),
      server,
      socketRedisAdapter,
      redisClient: client,
      database,
    });
  } catch (error) {
    console.error("Server shutdown failed:", error);
    exitCode = 1;
  } finally {
    process.exitCode = exitCode;
  }
}

async function startServer() {
  try {
    if (!port) {
      throw new Error("PORT environment variable is required");
    }
    validateAuthenticationConfig();
    validatePushNotificationConfig();

    await database.connect();
    await ensureCriticalDatabaseIndexes();
    await Payment.createIndexes();
    await client.connect();
    socketRedisAdapter = await attachSocketRedisAdapter({
      io: getIO(),
      redisClient: client,
    });

    const router = require("./router/index.router");
    router(app);

    await listen(server, port);
    startAiPlanCron(getIO());
    startCallTimeoutWorker(getIO());
    startPushNotificationWorker();
    startPresenceCleanupWorker(getIO());
    startMediaCleanupWorker();
    console.log(`App listening on port ${port}`);
  } catch (error) {
    console.error("Server startup failed:", error);
    await shutdown("STARTUP_FAILURE", 1);
  }
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
registerProcessFailureHandlers({ shutdown });

startServer();
