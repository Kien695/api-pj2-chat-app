const { Router } = require("express");
const { auth } = require("../middleware/auth.middleware");
const {
  createRateLimiter,
  getAuthenticatedRequestIdentifier,
} = require("../middleware/rateLimit.middleware");
const {
  confirmVnpayReturn,
  createPaymentUrl,
  getPaymentStatus,
  handleIpn,
  reconcileOrder,
} = require("../controller/vnpayPayment.controller");

const router = Router();
const limitQuery = createRateLimiter("vnpayQuery", {
  limit: 20,
  windowSeconds: 60,
  getIdentifier: getAuthenticatedRequestIdentifier,
});

router.post("/create-url", auth, createPaymentUrl);
router.get("/ipn", handleIpn);
router.get("/orders/:txnRef", auth, getPaymentStatus);
router.post("/confirm-return", auth, limitQuery, confirmVnpayReturn);
router.post("/orders/:txnRef/reconcile", auth, limitQuery, reconcileOrder);

module.exports = router;
