const express = require("express");
const {
  saveDriverBankDetails,
  getDriverBankDetails,
  createPaymentIntent,
  capturePayment,
  cancelPayment,
  getPaymentHistory,
  getCustomerId,
} = require("../controllers/payment.controller");
const { requireSignIn } = require("../helpers/authHelper");

//router object
const router = express.Router();

//routes

// Driver bank details (for fleet payouts)
router.post("/save-bank-details", requireSignIn, saveDriverBankDetails);
router.post("/get-bank-details", requireSignIn, getDriverBankDetails);

// Payment processing (authorization and capture flow)
router.post("/create-payment-intent", createPaymentIntent); // Customer app
router.post("/capture-payment", capturePayment); // Fleet web — after driver completes ride
router.post("/cancel-payment", cancelPayment); // Cancel ride or refund

// Payment history
router.post("/history", requireSignIn, getPaymentHistory);

// Helper endpoints
router.post("/get-customer-id", getCustomerId);

module.exports = router;
