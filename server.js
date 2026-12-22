require("dotenv").config();

const { createApp } = require("./src/app");

const instance = createApp();
const { config } = instance;

if (!config.ownerEmail || !config.ownerPassword) {
  console.warn("هشدار: OWNER_EMAIL و OWNER_PASSWORD تنظیم نشده‌اند؛ پنل مدیریت در دسترس نیست.");
}
if (!process.env.PAYMENT_CARD_NUMBER) {
  console.warn("هشدار: PAYMENT_CARD_NUMBER تنظیم نشده؛ صفحه پرداخت اطلاعات کارت را نشان نمی‌دهد.");
}

const server = instance.app.listen(config.port, () => {
  console.log(`VORTEX listening on port ${config.port} (data: ${config.dataDir})`);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    instance.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
