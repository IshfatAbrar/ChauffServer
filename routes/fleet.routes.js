const express = require("express");
const {
  getAllFleets,
  registerFleet,
  createFleetStripeAccount,
  createFleetAccountLink,
  checkFleetStripeVerification,
  getFleetDetails,
} = require("../controllers/fleet.controller");
const { requireSignIn } = require("../helpers/authHelper");

const router = express.Router();

// Public routes
router.get("/all", getAllFleets); // For driver signup - get list of fleets

// Fleet management routes (for Web App)
router.post("/register", registerFleet);
router.post("/stripe-create", createFleetStripeAccount);
router.post("/stripe-onboarding-link", createFleetAccountLink);
router.post("/stripe-verify", checkFleetStripeVerification);

// Protected routes (for drivers to view their fleet)
router.post("/details", requireSignIn, getFleetDetails);

module.exports = router;

