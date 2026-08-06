const Fleet = require("../models/fleet.model");
const Driver = require("../models/drivers.model");
const { hashPassword } = require("../helpers/authHelper");
const Stripe = require("stripe");
const stripeUS = new Stripe(process.env.STRIPE_US_PUBLISHABLE_KEY);
const stripeAU = new Stripe(process.env.STRIPE_AU_PUBLISHABLE_KEY);

const getStripeClientForRegion = (regionOrCurrency) => {
  const value = String(regionOrCurrency || "").toLowerCase();
  if (value === "au" || value === "australia" || value === "aud") {
    return stripeAU;
  }
  return stripeUS;
};

const getStripeCountryForRegion = (regionOrCurrency) => {
  const value = String(regionOrCurrency || "").toLowerCase();
  if (value === "au" || value === "australia" || value === "aud") {
    return "AU";
  }
  return "US";
};

// Get all fleets (for driver signup)
const getAllFleets = async (req, res) => {
  try {
    const fleets = await Fleet.find({}).select(
      "businessName _id estimatedFleetSize"
    );

    res.status(200).send({
      success: true,
      fleets,
    });
  } catch (error) {
    console.error("Error fetching fleets:", error);
    res.status(500).send({
      success: false,
      message: "Error fetching fleets",
      error: error.message,
    });
  }
};

// Register a new fleet (called from Web App)
const registerFleet = async (req, res) => {
  try {
    const {
      contactName,
      businessName,
      email,
      phone,
      password,
      companyRegistrationNumber,
      address,
      website,
      estimatedFleetSize,
      notes,
    } = req.body;

    // Validation
    if (!contactName || !businessName || !email || !phone || !password) {
      return res.status(400).send({
        success: false,
        message: "Please provide all required fields",
      });
    }

    if (password.length < 6) {
      return res.status(400).send({
        success: false,
        message: "Password must be at least 6 characters long",
      });
    }

    // Check if fleet already exists
    const existingFleet = await Fleet.findOne({
      $or: [{ email }, { phone }],
    });

    if (existingFleet) {
      return res.status(400).send({
        success: false,
        message: "Fleet with this email or phone already exists",
      });
    }

    // Hash password
    const hashedPassword = await hashPassword(password);

    // Create fleet
    const fleet = await Fleet.create({
      contactName,
      businessName,
      email,
      phone,
      password: hashedPassword,
      companyRegistrationNumber,
      address,
      website,
      estimatedFleetSize,
      notes,
      status: "pending_review",
      isActive: false,
    });

    res.status(201).send({
      success: true,
      message: "Fleet registered successfully. Awaiting admin approval.",
      fleetId: fleet._id,
    });
  } catch (error) {
    console.error("Error registering fleet:", error);
    res.status(500).send({
      success: false,
      message: "Error registering fleet",
      error: error.message,
    });
  }
};

// Create Stripe Connect Account for Fleet (called from Web App)
const createFleetStripeAccount = async (req, res) => {
  try {
    const { fleetId } = req.body;

    if (!fleetId) {
      return res.status(400).send({
        success: false,
        message: "Fleet ID is required",
      });
    }

    const fleet = await Fleet.findById(fleetId);

    if (!fleet) {
      return res.status(404).send({
        success: false,
        message: "Fleet not found",
      });
    }

    // Check if fleet already has a Stripe account
    if (fleet.stripeAccountID) {
      return res.status(400).send({
        success: false,
        message: "Fleet already has a Stripe account",
        stripeAccountID: fleet.stripeAccountID,
      });
    }

    // Create Stripe Connect Express account
    const account = await stripe.accounts.create({
      type: "express",
      country: "US",
      email: fleet.email,
      capabilities: {
        transfers: { requested: true },
      },
      business_type: "company",
      company: {
        name: fleet.businessName,
      },
      metadata: {
        fleetId: fleet._id.toString(),
        businessName: fleet.businessName,
      },
    });

    // Save Stripe account ID
    fleet.stripeAccountID = account.id;
    await fleet.save();

    res.status(200).send({
      success: true,
      message: "Stripe Connect account created successfully",
      stripeAccountID: account.id,
    });
  } catch (error) {
    console.error("Error creating Stripe account:", error);
    res.status(500).send({
      success: false,
      message: "Error creating Stripe account",
      error: error.message,
    });
  }
};

// Create Account Link for Fleet Onboarding (called from Web App)
const createFleetAccountLink = async (req, res) => {
  try {
    const { fleetId } = req.body;

    if (!fleetId) {
      return res.status(400).send({
        success: false,
        message: "Fleet ID is required",
      });
    }

    const fleet = await Fleet.findById(fleetId);

    if (!fleet || !fleet.stripeAccountID) {
      return res.status(404).send({
        success: false,
        message: "Fleet or Stripe account not found",
      });
    }

    // Create onboarding link
    const accountLink = await stripe.accountLinks.create({
      account: fleet.stripeAccountID,
      refresh_url: `${process.env.FRONTEND_URL}/fleet/onboarding?refresh=true`,
      return_url: `${process.env.FRONTEND_URL}/fleet/dashboard`,
      type: "account_onboarding",
    });

    res.status(200).send({
      success: true,
      url: accountLink.url,
    });
  } catch (error) {
    console.error("Error creating account link:", error);
    res.status(500).send({
      success: false,
      message: "Error creating account link",
      error: error.message,
    });
  }
};

// Check if Fleet Stripe Account is Verified (called from Web App)
const checkFleetStripeVerification = async (req, res) => {
  try {
    const { fleetId } = req.body;

    if (!fleetId) {
      return res.status(400).send({
        success: false,
        message: "Fleet ID is required",
      });
    }

    const fleet = await Fleet.findById(fleetId);

    if (!fleet || !fleet.stripeAccountID) {
      return res.status(404).send({
        success: false,
        message: "Fleet or Stripe account not found",
      });
    }

    // Retrieve account from Stripe
    const account = await stripe.accounts.retrieve(fleet.stripeAccountID);

    // Update fleet verification status
    fleet.stripeAccountVerified = account.details_submitted;
    await fleet.save();

    res.status(200).send({
      success: true,
      stripeAccountVerified: account.details_submitted,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
    });
  } catch (error) {
    console.error("Error checking Stripe verification:", error);
    res.status(500).send({
      success: false,
      message: "Error checking Stripe verification",
      error: error.message,
    });
  }
};

// Get Fleet Details (for driver to view their fleet info)
const getFleetDetails = async (req, res) => {
  try {
    const { fleetId } = req.body;

    if (!fleetId) {
      return res.status(400).send({
        success: false,
        message: "Fleet ID is required",
      });
    }

    const fleet = await Fleet.findById(fleetId).select(
      "businessName contactName email phone address website stripeAccountVerified isActive status bookingSettings"
    );

    if (!fleet) {
      return res.status(404).send({
        success: false,
        message: "Fleet not found",
      });
    }

    res.status(200).send({
      success: true,
      fleet,
    });
  } catch (error) {
    console.error("Error fetching fleet details:", error);
    res.status(500).send({
      success: false,
      message: "Error fetching fleet details",
      error: error.message,
    });
  }
};

module.exports = {
  getAllFleets,
  registerFleet,
  createFleetStripeAccount,
  createFleetAccountLink,
  checkFleetStripeVerification,
  getFleetDetails,
};
