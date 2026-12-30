const cron = require("node-cron");
const { downgradeExpiredAiPlus } = require("./aiPlan.service");
const { writeLog } = require("../utils/structuredLogger");

let task;
let activeRun;

async function expireAiPlusPlans(io, now = new Date()) {
  // Duyệt hết các gói đến hạn mà không tải toàn bộ danh sách user lên bộ nhớ.
  // Mỗi lần hạ gói chỉ một tiến trình nhận được ID để gửi thông báo.
  while (await downgradeExpiredAiPlus({ now, io })) {
    // Tiếp tục đến khi không còn gói hết hạn tại mốc kiểm tra.
  }
}

function startAiPlanCron(io) {
  if (task) return;
  // Chạy vào đầu mỗi giờ, không chạy chồng hai lượt trên cùng tiến trình.
  task = cron.schedule(
    "0 * * * *",
    () => {
      activeRun = expireAiPlusPlans(io)
        .catch((error) => writeLog("error", "ai_plan_cron_failed", { error }))
        .finally(() => {
          activeRun = undefined;
        });
      return activeRun;
    },
    { noOverlap: true },
  );
}

async function stopAiPlanCron() {
  if (!task) return;
  await task.destroy();
  task = undefined;
  await activeRun;
}

module.exports = { startAiPlanCron, stopAiPlanCron };
