const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { test } = require("node:test");
const mongoose = require("mongoose");
const Payment = require("../model/payment.model");
const User = require("../model/user.model");
const { getIO } = require("../socket");
const { confirmVnpayReturn, handleIpn, reconcileOrder } = require("../controller/vnpayPayment.controller");
const { formatVnpayDate, signVnpayParams } = require("../utils/vnpay");

const owner = new mongoose.Types.ObjectId();
const created = new Date("2026-10-07T12:03:04Z");
const txnRef = `${owner}${created.getTime()}0123456789abcdef`;
const secret = "test-only-hash-secret";
const gatewayFields = {
  vnp_TmnCode: "SANDBOX1",
  vnp_TxnRef: txnRef,
  vnp_Amount: "20000000",
  vnp_ResponseCode: "00",
  vnp_TransactionStatus: "00",
  vnp_TransactionNo: "123456",
};

const hmac = (data) => createHmac("sha512", secret).update(data).digest("hex");

function signedReturn(fields = gatewayFields) {
  return new URLSearchParams({ ...fields, vnp_SecureHash: signVnpayParams(fields, secret) }).toString();
}

function signedQueryResponse(overrides) {
  const fields = {
    vnp_ResponseId: "resp1",
    vnp_Command: "querydr",
    vnp_ResponseCode: "00",
    vnp_Message: "Query Success",
    vnp_TmnCode: "SANDBOX1",
    vnp_TxnRef: txnRef,
    vnp_Amount: 20000000,
    vnp_BankCode: "NCB",
    vnp_PayDate: "20261007190355",
    vnp_TransactionNo: "123456",
    vnp_TransactionType: "01",
    vnp_TransactionStatus: "00",
    vnp_OrderInfo: "Nang cap goi AI Plus 30 ngay",
    ...overrides,
  };
  return { ...fields, vnp_SecureHash: hmac([...Object.values(fields), "", ""].join("|")) };
}

function response(userId = owner) {
  return {
    locals: { userId },
    statusCode: 200,
    set() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { return { statusCode: this.statusCode, body }; },
  };
}

function setup(t) {
  const settings = {
    NODE_ENV: "production",
    VNP_TMN_CODE: "SANDBOX1",
    VNP_HASH_SECRET: secret,
    VNP_URL: "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html",
    VNP_QUERY_URL: "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction",
    VNP_RETURN_URL: "http://localhost:5173/vnpay-return",
    VNP_QUERY_IP: "127.0.0.1",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const state = { upgrades: 0, notifications: 0, queries: 0, queryOverrides: {} };
  const payment = {
    _id: new mongoose.Types.ObjectId(),
    userId: owner,
    txnRef,
    amountVnd: 200000,
    status: "PENDING",
    createdAt: new Date(created.getTime() + 1000),
    async save({ session }) { assert.ok(session); },
  };
  const session = { async withTransaction(work) { await work(); }, async endSession() {} };
  t.mock.method(mongoose, "startSession", async () => session);
  t.mock.method(Payment, "findOne", (filter) => {
    const order = filter.txnRef === txnRef && (!filter.userId || filter.userId === owner) ? payment : null;
    return { lean: async () => order, session: async () => order };
  });
  t.mock.method(Payment, "updateOne", async (filter, update) => {
    if (payment.status !== filter.status || payment.lastQueryAt) return { matchedCount: 0 };
    assert.equal(filter._id, payment._id);
    Object.assign(payment, update.$set);
    return { matchedCount: 1 };
  });
  t.mock.method(User, "updateOne", async (filter, update, options) => {
    assert.equal(filter._id, owner);
    assert.equal(options.session, session);
    state.upgrades++;
    state.plan = update.$set;
    return { matchedCount: 1 };
  });
  t.mock.method(User, "findById", () => ({
    select: () => {
      const lean = async () => state.plan ?? { aiPlan: "FREE" };
      return { lean, session: () => ({ lean }) };
    },
  }));
  const socketManager = getIO();
  t.mock.method(socketManager, "to", (id) => {
    assert.equal(id, String(owner));
    return { emit: (event) => {
      assert.equal(event, "SERVER_AI_PLUS_UPGRADED");
      state.notifications++;
    } };
  });
  t.mock.method(global, "fetch", async (url, request) => {
    state.queries++;
    assert.equal(url.href, settings.VNP_QUERY_URL);
    assert.equal(request.method, "POST");
    const { vnp_SecureHash, ...fields } = JSON.parse(request.body);
    state.queriedTransactionNo = fields.vnp_TransactionNo;
    assert.equal(fields.vnp_Command, "querydr");
    assert.equal(fields.vnp_TransactionDate, formatVnpayDate(created));
    const data = [
      fields.vnp_RequestId, "2.1.0", "querydr", "SANDBOX1", txnRef,
      "20261007190304", fields.vnp_CreateDate, "127.0.0.1", fields.vnp_OrderInfo,
    ].join("|");
    assert.equal(vnp_SecureHash, hmac(data));
    if (state.queryGate) await state.queryGate;
    const result = state.unsignedError
      ? { vnp_ResponseCode: "99", vnp_Message: "Unexpected error" }
      : signedQueryResponse(state.queryOverrides);
    if (state.tamperQuery) result.vnp_Amount++;
    return new Response(JSON.stringify(result));
  });
  return { state, payment };
}

const confirm = (query = signedReturn(), res = response()) =>
  confirmVnpayReturn({ body: { returnQuery: query } }, res);

test("renewing adds 30 days to the existing active Plus expiry", async (t) => {
  const { state } = setup(t);
  const started = new Date(Date.now() - 86400000);
  const expiry = new Date(Date.now() + 86400000);
  state.plan = { aiPlan: "PLUS", aiPlusStartedAt: started, aiPlusExpiredAt: expiry };
  assert.equal((await confirm()).body.status, "PAID");
  assert.equal(state.plan.aiPlusStartedAt, started);
  assert.equal(state.plan.aiPlusExpiredAt - expiry, 30 * 86400000);
});

test("confirms a signed localhost Sandbox return without QueryDr and settles only once", async (t) => {
  const { state, payment } = setup(t);
  process.env.NODE_ENV = "development";
  assert.equal((await confirm(signedReturn().replace("20000000", "100"))).statusCode, 400);
  assert.equal((await confirm(signedReturn(), response(new mongoose.Types.ObjectId()))).statusCode, 404);
  assert.equal((await confirm(signedReturn({ ...gatewayFields, vnp_Amount: "100" }))).statusCode, 400);
  assert.equal(payment.status, "PENDING");
  assert.equal((await confirm()).body.status, "PAID");
  assert.equal((await confirm()).body.status, "PAID");
  const ipn = await handleIpn({ query: Object.fromEntries(new URLSearchParams(signedReturn())) }, response());
  assert.equal(ipn.body.RspCode, "02");
  assert.deepEqual([state.queries, state.upgrades, state.notifications], [0, 1, 1]);
});

test("requires QueryDr for a public return URL even with development enabled", async (t) => {
  const { state } = setup(t);
  process.env.NODE_ENV = "development";
  process.env.VNP_RETURN_URL = "https://chat.example.test/vnpay-return";
  assert.equal((await confirm()).body.status, "PAID");
  assert.equal(state.queries, 1);
});

test("confirms signed return via QueryDr and keeps retries and IPN idempotent", async (t) => {
  const { state, payment } = setup(t);
  const first = await confirm();
  assert.equal(first.body.status, "PAID");
  assert.equal(state.queriedTransactionNo, gatewayFields.vnp_TransactionNo);
  assert.equal(payment.status, "PAID");
  assert.equal(first.body.plan.aiPlan, "PLUS");
  assert.equal(state.plan.aiPlusExpiredAt - state.plan.aiPlusStartedAt, 30 * 86400000);
  assert.equal((await confirm()).body.status, "PAID");
  const ipn = await handleIpn({ query: Object.fromEntries(new URLSearchParams(signedReturn())) }, response());
  assert.equal(ipn.body.RspCode, "02");
  assert.deepEqual([state.queries, state.upgrades, state.notifications], [1, 1, 1]);
});

test("rejects tampering, wrong owner, merchant and amount before querying VNPay", async (t) => {
  const { state, payment } = setup(t);
  assert.equal((await confirm(signedReturn().replace("20000000", "100"))).statusCode, 400);
  assert.equal((await confirm(`${signedReturn()}&vnp_Amount=20000000`)).statusCode, 400);
  assert.equal((await confirm(signedReturn(), response(new mongoose.Types.ObjectId()))).statusCode, 404);
  assert.equal((await confirm(signedReturn({ ...gatewayFields, vnp_TmnCode: "OTHER" }))).statusCode, 400);
  assert.equal((await confirm(signedReturn({ ...gatewayFields, vnp_Amount: "100" }))).statusCode, 400);
  assert.equal(payment.status, "PENDING");
  assert.equal(state.queries, 0);
});

test("keeps pending unless a signed QueryDr result matches the order and confirms payment", async (t) => {
  const { state, payment } = setup(t);
  state.tamperQuery = true;
  assert.equal((await confirm()).statusCode, 502);
  state.tamperQuery = false;
  payment.lastQueryAt = null;
  state.queryOverrides = { vnp_TxnRef: "another-order" };
  assert.equal((await confirm()).statusCode, 502);
  payment.lastQueryAt = null;
  state.queryOverrides = { vnp_TransactionNo: "654321" };
  assert.equal((await confirm()).statusCode, 502);
  payment.lastQueryAt = null;
  state.queryOverrides = { vnp_TransactionStatus: "01" };
  assert.equal((await confirm()).body.status, "PENDING");
  assert.equal(state.upgrades, 0);
});

test("reports Sandbox code 99 and preserves the pending order", async (t) => {
  const { state, payment } = setup(t);
  state.unsignedError = true;
  const result = await confirm();
  assert.equal(result.statusCode, 502);
  assert.equal(result.body.code, "VNPAY_QUERYDR_UNAVAILABLE");
  assert.equal(payment.status, "PENDING");
  assert.equal(state.upgrades, 0);
});

test("reconciles a legacy pending order while an overlapping IPN settles it only once", async (t) => {
  const { state } = setup(t);
  let releaseQuery;
  state.queryGate = new Promise((resolve) => { releaseQuery = resolve; });
  const pendingReconciliation = reconcileOrder({ params: { txnRef } }, response());
  const overlapping = await reconcileOrder({ params: { txnRef } }, response());
  assert.equal(overlapping.body.status, "PENDING");
  const ipn = await handleIpn({ query: Object.fromEntries(new URLSearchParams(signedReturn())) }, response());
  assert.equal(ipn.body.RspCode, "00");
  releaseQuery();
  assert.equal((await pendingReconciliation).body.status, "PAID");
  assert.equal(state.queriedTransactionNo, undefined);
  assert.deepEqual([state.queries, state.upgrades, state.notifications], [1, 1, 1]);
});
