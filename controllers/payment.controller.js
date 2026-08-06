const Stripe = require("stripe");
const STRIPE_US_SECRET =
  process.env.STRIPE_SECRET_US ||
  process.env.STRIPE_US_SECRET_KEY ||
  process.env.STRIPE_US_SECRET ||
  process.env.STRIPE_SECRET;
const STRIPE_AU_SECRET =
  process.env.STRIPE_SECRET_AU ||
  process.env.STRIPE_AU_SECRET_KEY ||
  process.env.STRIPE_AU_SECRET ||
  process.env.STRIPE_SECRET;
const stripeUS = new Stripe(STRIPE_US_SECRET);
const stripeAU = new Stripe(STRIPE_AU_SECRET);
const stripeKeyStatus = {
  hasUSKey: Boolean(STRIPE_US_SECRET),
  hasAUKey: Boolean(STRIPE_AU_SECRET),
  auEqualsUs: Boolean(STRIPE_US_SECRET && STRIPE_AU_SECRET && STRIPE_US_SECRET === STRIPE_AU_SECRET),
};
if (!stripeKeyStatus.hasAUKey) {
  console.warn("[Stripe] STRIPE_AU_SECRET not set. AU requests will use US key.");
}
if (stripeKeyStatus.auEqualsUs) {
  console.warn("[Stripe] STRIPE_AU_SECRET matches US key. AU requests will use the same account.");
}
const Driver = require("../models/drivers.model");
const Booking = require("../models/bookings.model");
const Fleet = require("../models/fleet.model");
const { calculateRidePrice } = require("../utils/pricing.utils");

const getStripeClientForRegion = (regionOrCurrency) => {
  const value = String(regionOrCurrency || "").toLowerCase();
  if (value === "au" || value === "australia" || value === "aud") {
    return stripeAU;
  }
  return stripeUS;
};

const getBookingRegion = (booking, fallback) => {
  return (
    booking?.customerRegion ||
    booking?.region ||
    booking?.currency ||
    booking?.payment?.currency ||
    fallback
  );
};

const getAlternateStripeClient = (client) => {
  return client === stripeAU ? stripeUS : stripeAU;
};

const retrievePaymentIntentWithFallback = async (
  primaryClient,
  alternateClient,
  paymentIntentId
) => {
  try {
    const paymentIntent = await primaryClient.paymentIntents.retrieve(
      paymentIntentId
    );
    return { paymentIntent, stripeClient: primaryClient };
  } catch (error) {
    const message = String(error?.message || "");
    const isMissing =
      error?.code === "resource_missing" ||
      message.includes("No such payment_intent");
    if (!isMissing) throw error;

    if (alternateClient === primaryClient) {
      throw error;
    }

    try {
      const paymentIntent = await alternateClient.paymentIntents.retrieve(
        paymentIntentId
      );
      return { paymentIntent, stripeClient: alternateClient };
    } catch (fallbackError) {
      const fallbackMessage = String(fallbackError?.message || "");
      const fallbackMissing =
        fallbackError?.code === "resource_missing" ||
        fallbackMessage.includes("No such payment_intent");
      if (fallbackMissing) {
        console.error(
          "[Stripe] PaymentIntent not found in either region account.",
          {
            paymentIntentId,
          }
        );
      }
      throw fallbackError;
    }
  }
};

// Save driver's bank details (for manual fleet payouts)
const saveDriverBankDetails = async (req, res) => {
  const { driverId, accountName, bsb, accountNumber, bankName } = req.body;

  try {
    const driver = await Driver.findById(driverId);
    if (!driver) {
      return res.status(404).send({
        success: false,
        message: "Driver not found",
      });
    }

    // Save bank details to driver profile
    driver.bankDetails = {
      accountName,
      bsb,
      accountNumber,
      bankName,
    };
    await driver.save();

    res.status(200).send({
      success: true,
      message: "Bank details saved successfully",
    });
  } catch (error) {
    console.error("Error saving bank details:", error);
    res.status(500).send({ success: false, error: error.message });
  }
};

// Get driver's bank details
const getDriverBankDetails = async (req, res) => {
  try {
    const { driverId } = req.body;
    const driver = await Driver.findById(driverId);

    if (!driver || !driver.bankDetails) {
      return res.status(404).send({
        success: false,
        message: "No bank details found",
      });
    }

    res.status(200).send({
      success: true,
      bankName: driver.bankDetails.bankName,
      last4: driver.bankDetails.accountNumber
        ? driver.bankDetails.accountNumber.slice(-4)
        : "",
      account_holder_name: driver.bankDetails.accountName,
      bsb: driver.bankDetails.bsb,
    });
  } catch (error) {
    console.error("Error getting bank details:", error);
    return res.status(500).send({ success: false, error: error.message });
  }
};

// Create Payment Intent with Authorization Hold (called from Customer App)
const createPaymentIntent = async (req, res) => {
  const { amount, customerId, paymentMethodId, metadata } = req.body;

  try {
    if (!amount || !customerId || !paymentMethodId) {
      return res.status(400).send({
        success: false,
        message: "Amount, customer ID, and payment method ID are required",
      });
    }

    const region =
      req.body.customerRegion ||
      req.body.region ||
      req.body.currency ||
      metadata?.customerRegion ||
      metadata?.region ||
      metadata?.currency;
    const stripeClient = getStripeClientForRegion(region);

    // Create payment intent with manual capture (authorization hold)
    const paymentIntent = await stripeClient.paymentIntents.create({
      amount: Math.round(amount * 100), // Convert to cents
      currency: "usd",
      customer: customerId,
      payment_method: paymentMethodId,
      capture_method: "manual", // This creates an authorization hold
      confirm: true,
      metadata: metadata || {},
    });

    res.status(200).send({
      success: true,
      paymentIntentId: paymentIntent.id,
      status: paymentIntent.status,
      amount: amount,
      message: "Payment authorization successful. Funds are on hold.",
    });
  } catch (error) {
    console.error("Error creating payment intent:", error);
    res.status(500).send({
      success: false,
      error: error.message,
      message: "Failed to authorize payment",
    });
  }
};

// Capture Payment and Transfer to Fleet (called when ride completes)
const capturePayment = async (req, res) => {
  const { paymentIntentId, finalAmount, bookingId } = req.body;

  try {
    console.log("=== Payment Capture Request ===");
    console.log("Payment Intent ID:", paymentIntentId);
    console.log("Final Amount:", finalAmount);
    console.log("Booking ID:", bookingId);

    if (!paymentIntentId) {
      return res.status(400).send({
        success: false,
        message: "Payment Intent ID is required",
      });
    }

    // Get booking to find the driver and fleet
    console.log("Fetching booking with driver and fleet...");
    const booking = await Booking.findById(bookingId).populate({
      path: "chauffeur",
      populate: { path: "fleet" },
    });

    if (!booking) {
      console.error("Booking not found:", bookingId);
      return res.status(404).send({
        success: false,
        message: "Booking not found",
      });
    }

    const rideStatus = booking.status;
    const paymentStatus = booking.payment?.status;
    const capturableRideStatuses = ["accepted", "in_progress", "completed", "complete"];
    if (!capturableRideStatuses.includes(rideStatus)) {
      return res.status(409).send({
        success: false,
        message: `Cannot capture payment for booking in status: ${rideStatus}`,
      });
    }

    if (paymentStatus === "completed") {
      return res.status(409).send({
        success: false,
        message: "Payment has already been captured for this booking",
      });
    }

    if (
      paymentStatus &&
      !["pending", "processing"].includes(paymentStatus)
    ) {
      return res.status(409).send({
        success: false,
        message: `Cannot capture payment while payment status is: ${paymentStatus}`,
      });
    }

    console.log("Booking found:", booking._id);
    console.log("Driver ID:", booking.chauffeur?._id);
    console.log("Fleet ID:", booking.chauffeur?.fleet?._id);

    const driver = booking.chauffeur;
    if (!driver) {
      console.error("Driver not found in booking");
      return res.status(404).send({
        success: false,
        message: "Driver not found in booking",
      });
    }

    if (!driver.fleet) {
      console.error("Fleet not found for driver:", driver._id);
      return res.status(404).send({
        success: false,
        message: "Driver is not assigned to a fleet. Please contact support.",
      });
    }

    const fleet = driver.fleet;
    console.log("Fleet Name:", fleet.businessName);
    console.log("Fleet Stripe Account ID:", fleet.stripeAccountID);
    console.log("Fleet Verified:", fleet.stripeAccountVerified);

    if (!fleet.stripeAccountID) {
      console.error("Fleet missing Stripe account:", fleet._id);
      return res.status(400).send({
        success: false,
        message: "Fleet does not have a Stripe account configured. Please contact your fleet admin.",
      });
    }

    if (!fleet.stripeAccountVerified) {
      console.error("Fleet Stripe account not verified:", fleet._id);
      return res.status(400).send({
        success: false,
        message: "Fleet Stripe account is not verified. Please contact your fleet admin.",
      });
    }

    const bookingRegion = getBookingRegion(booking);
    const initialStripeClient = getStripeClientForRegion(bookingRegion);
    const fallbackStripeClient = getAlternateStripeClient(initialStripeClient);
    console.log("Stripe Region:", bookingRegion || "us");
    console.log(
      "Stripe Key Status:",
      JSON.stringify({
        hasUSKey: stripeKeyStatus.hasUSKey,
        hasAUKey: stripeKeyStatus.hasAUKey,
        auEqualsUs: stripeKeyStatus.auEqualsUs,
      })
    );

    // Retrieve the payment intent (fallback to other region if not found)
    console.log("Retrieving payment intent from Stripe...");
    const { paymentIntent, stripeClient } =
      await retrievePaymentIntentWithFallback(
        initialStripeClient,
        fallbackStripeClient,
        paymentIntentId
      );
    console.log("Payment Intent Status:", paymentIntent.status);

    if (paymentIntent.status !== "requires_capture") {
      return res.status(400).send({
        success: false,
        message: `Payment cannot be captured. Current status: ${paymentIntent.status}`,
      });
    }

    // Calculate actual ride price based on time, distance, tolls, and car type
    console.log("=== Calculating Actual Ride Price ===");
    console.log("Selected Car:", booking.selectedCar);
    console.log("Timeline:", booking.timeline);
    console.log("Distance:", booking.distance);
    console.log("Toll:", booking.toll);

    const priceBreakdown = calculateRidePrice(booking);
    const calculatedAmount = priceBreakdown.totalPrice;

    console.log("=== Price Breakdown ===");
    console.log("Base Fare:", priceBreakdown.baseFare);
    console.log("Time Charge:", `$${priceBreakdown.timeCharge.toFixed(2)} (${priceBreakdown.minutes.toFixed(2)} min × $${priceBreakdown.pricing.perMinute}/min)`);
    console.log("Distance Charge:", `$${priceBreakdown.distanceCharge.toFixed(2)} (${priceBreakdown.miles.toFixed(2)} mi × $${priceBreakdown.pricing.perMile}/mi)`);
    console.log("Toll Charge:", `$${priceBreakdown.tollCharge.toFixed(2)}`);
    
    // Log penalties if any
    if (priceBreakdown.penalties) {
      if (priceBreakdown.penalties.arrivalPenalty.penaltyCharge > 0) {
        console.log("Arrival Penalty:", `$${priceBreakdown.penalties.arrivalPenalty.penaltyCharge.toFixed(2)} (${priceBreakdown.penalties.arrivalPenalty.penaltyMinutes.toFixed(2)} min overtime after ${priceBreakdown.penalties.arrivalPenalty.totalWaitMinutes.toFixed(2)} min wait)`);
      }
      if (priceBreakdown.penalties.stopoverPenalties.totalPenaltyCharge > 0) {
        console.log("Stopover Penalties:", `$${priceBreakdown.penalties.stopoverPenalties.totalPenaltyCharge.toFixed(2)} (${priceBreakdown.penalties.stopoverPenalties.totalPenaltyMinutes.toFixed(2)} min total overtime across ${priceBreakdown.penalties.stopoverPenalties.waypointPenalties.length} waypoint(s))`);
      }
    }
    console.log("Penalty Charge:", `$${priceBreakdown.penaltyCharge.toFixed(2)}`);
    console.log("Total Calculated Price:", calculatedAmount);

    // Determine capture amounts
    const authorizedAmount = paymentIntent.amount / 100;
    const baseChargeAmount = calculatedAmount - priceBreakdown.penaltyCharge; // Amount without penalties
    const penaltyAmount = priceBreakdown.penaltyCharge; // Penalty amount to charge separately
    const totalCalculatedAmount = calculatedAmount || finalAmount || authorizedAmount;

    console.log("Authorized Amount:", authorizedAmount);
    console.log("Base Charge Amount (without penalties):", baseChargeAmount);
    console.log("Penalty Amount:", penaltyAmount);
    console.log("Total Calculated Amount:", totalCalculatedAmount);

    // If total calculated amount exceeds authorized amount, charge penalties separately
    let penaltyPaymentIntent = null;
    let penaltyChargeSuccess = false;

    if (totalCalculatedAmount > authorizedAmount && penaltyAmount > 0) {
      console.log("=== Charging Penalty Separately ===");
      console.log(`Total ($${totalCalculatedAmount}) exceeds authorized ($${authorizedAmount})`);
      console.log(`Penalty amount to charge separately: $${penaltyAmount}`);

      try {
        // Create a new payment intent for the penalty amount
        // Use off_session since customer is not present, and specify payment method explicitly
        penaltyPaymentIntent = await stripeClient.paymentIntents.create({
          amount: Math.round(penaltyAmount * 100), // Convert to cents
          currency: "usd",
          customer: paymentIntent.customer,
          payment_method: paymentIntent.payment_method,
          off_session: true, // Customer is not present, charge without interaction
          confirm: true, // Charge immediately
          description: `Penalty charges for booking ${bookingId}`,
          metadata: {
            bookingId: bookingId,
            originalPaymentIntentId: paymentIntentId,
            penaltyType: "overtime_penalties",
          },
          // Explicitly configure payment methods to avoid redirect-based methods
          payment_method_types: ['card'], // Only use card payment method
        });

        console.log("Penalty payment intent created and charged:", penaltyPaymentIntent.id);
        console.log("Penalty payment status:", penaltyPaymentIntent.status);
        penaltyChargeSuccess = penaltyPaymentIntent.status === "succeeded";
      } catch (penaltyError) {
        console.error("Error charging penalty separately:", penaltyError);
        
        // If payment requires action (like 3D Secure), we can't charge it automatically
        if (penaltyError.payment_intent) {
          const paymentIntent = penaltyError.payment_intent;
          console.error("Penalty payment requires customer action:", paymentIntent.status);
          console.warn("Penalty requires customer authentication, cannot charge automatically");
        }
        
        // Continue with base charge - penalty will be noted but not charged
        console.warn("Penalty could not be charged separately, continuing with base charge only");
      }
    } else if (totalCalculatedAmount > authorizedAmount && penaltyAmount === 0) {
      // If overcharge but no penalty, try to increment authorization
      const incrementAmount = Math.round((totalCalculatedAmount - authorizedAmount) * 100);
      
      try {
        console.log(`Incrementing authorization by $${incrementAmount / 100}...`);
        
        const incrementedIntent = await stripeClient.paymentIntents.incrementAuthorization(
          paymentIntentId,
          {
            amount: incrementAmount,
          }
        );
        
        console.log("Authorization incremented successfully");
        console.log("New authorized amount:", incrementedIntent.amount / 100);
      } catch (incrementError) {
        console.error("Error incrementing authorization:", incrementError);
        // If increment fails, capture only authorized amount
        console.warn("Could not increment authorization, capturing authorized amount only");
      }
    }

    // Capture the base payment (up to authorized amount)
    // If penalties were charged separately, capture only base amount
    // Otherwise, try to capture the full calculated amount (up to authorized)
    let captureAmount;
    if (penaltyChargeSuccess) {
      // Penalties charged separately, so capture base amount only (up to authorized)
      captureAmount = Math.min(baseChargeAmount, authorizedAmount);
    } else {
      // No penalty or penalty charge failed, capture what we can (up to authorized)
      captureAmount = Math.min(totalCalculatedAmount, authorizedAmount);
    }

    console.log("Final capture amount for original payment:", captureAmount);

    // Calculate fees
    const platformFeePercentage =
      parseFloat(process.env.PLATFORM_FEE_PERCENTAGE) || 10;
    const platformFee = (captureAmount * platformFeePercentage) / 100;
    const fleetAmount = captureAmount - platformFee;

    console.log("=== Payment Breakdown ===");
    console.log("Capture Amount:", captureAmount);
    console.log("Platform Fee (", platformFeePercentage, "%):", platformFee);
    console.log("Fleet Amount:", fleetAmount);

    // Capture the payment
    console.log("Capturing payment from Stripe...");
    const capturedPayment = await stripeClient.paymentIntents.capture(
      paymentIntentId,
      {
        amount_to_capture: Math.round(captureAmount * 100),
      }
    );

    console.log("Payment captured successfully!");
    console.log("Captured Payment ID:", capturedPayment.id);

    // Try to create a transfer to the fleet's connected account for base payment
    let transfer = null;
    let transferError = null;
    
    try {
      console.log("Creating transfer to fleet for base payment...");
      transfer = await stripeClient.transfers.create({
        amount: Math.round(fleetAmount * 100),
        currency: "usd",
        destination: fleet.stripeAccountID,
        transfer_group: `booking_${bookingId}`,
        metadata: {
          bookingId: bookingId,
          driverId: driver._id.toString(),
          fleetId: fleet._id.toString(),
          paymentType: "base",
        },
      });

      console.log("Base transfer created successfully!");
      console.log("Transfer ID:", transfer.id);
    } catch (transferErr) {
      console.error("=== Transfer Error (Payment was captured successfully) ===");
      console.error("Transfer Error:", transferErr.message);
      transferError = transferErr.message;
      
      // Check if it's the test mode insufficient funds error
      if (transferErr.message.includes("insufficient available funds")) {
        console.log("Note: This is a Stripe test mode limitation. In production, funds from captured payments are immediately available for transfers.");
      }
    }

    // Handle penalty payment transfer if penalty was charged separately
    let penaltyTransfer = null;
    let penaltyTransferError = null;
    
    if (penaltyChargeSuccess && penaltyPaymentIntent) {
      try {
        // Calculate fees for penalty payment
        const penaltyPlatformFee = (penaltyAmount * platformFeePercentage) / 100;
        const penaltyFleetAmount = penaltyAmount - penaltyPlatformFee;

        console.log("Creating transfer to fleet for penalty payment...");
        penaltyTransfer = await stripeClient.transfers.create({
          amount: Math.round(penaltyFleetAmount * 100),
          currency: "usd",
          destination: fleet.stripeAccountID,
          transfer_group: `booking_${bookingId}_penalty`,
          metadata: {
            bookingId: bookingId,
            driverId: driver._id.toString(),
            fleetId: fleet._id.toString(),
            paymentType: "penalty",
            originalPaymentIntentId: paymentIntentId,
          },
        });

        console.log("Penalty transfer created successfully!");
        console.log("Penalty Transfer ID:", penaltyTransfer.id);
      } catch (penaltyTransferErr) {
        console.error("=== Penalty Transfer Error ===");
        console.error("Penalty Transfer Error:", penaltyTransferErr.message);
        penaltyTransferError = penaltyTransferErr.message;
      }
    }

    // Update booking with payment details and calculated price
    if (bookingId) {
      // Update the booking price with the total calculated amount (base + penalty)
      booking.price = totalCalculatedAmount;
      
      booking.payment = {
        ...(booking.payment?.toObject?.() || booking.payment || {}),
        paymentIntentId: paymentIntentId,
        penaltyPaymentIntentId: penaltyPaymentIntent?.id || null,
        transferId: transfer?.id || null,
        penaltyTransferId: penaltyTransfer?.id || null,
        status: (transfer && (!penaltyAmount || penaltyTransfer)) ? "completed" : "processing",
        processedAt: new Date(),
        platformFee: platformFee + (penaltyChargeSuccess ? (penaltyAmount * platformFeePercentage / 100) : 0),
        driverAmount: fleetAmount + (penaltyChargeSuccess ? (penaltyAmount - (penaltyAmount * platformFeePercentage / 100)) : 0),
        stripeFee: 0,
        failureReason: transferError || penaltyTransferError || undefined,
        // Store price breakdown for reference
        priceBreakdown: {
          baseFare: priceBreakdown.baseFare,
          timeCharge: priceBreakdown.timeCharge,
          distanceCharge: priceBreakdown.distanceCharge,
          tollCharge: priceBreakdown.tollCharge,
          penaltyCharge: priceBreakdown.penaltyCharge,
          minutes: priceBreakdown.minutes,
          miles: priceBreakdown.miles,
          carType: priceBreakdown.carType,
          penalties: priceBreakdown.penalties || null,
          penaltyChargedSeparately: penaltyChargeSuccess,
        },
      };
      const wasAlreadyCompleted = ["completed", "complete"].includes(booking.status);
      if (!wasAlreadyCompleted) {
        booking.status = "completed";
      }
      let reason = "Payment captured";
      if (penaltyChargeSuccess) {
        reason += ` and penalties charged separately ($${penaltyAmount})`;
      }
      if (transfer && (!penaltyAmount || penaltyTransfer)) {
        reason += " and transferred to fleet";
      } else {
        reason += ", transfer pending";
      }
      
      booking.statusHistory.push({
        status: wasAlreadyCompleted ? booking.status : "completed",
        timestamp: new Date(),
        updatedBy: "system",
        reason: reason,
      });
      await booking.save();

      console.log("Booking updated with payment details");

      // Add transaction to driver's record
      if (driver.addTransaction) {
        const totalGrossAmount = captureAmount + (penaltyChargeSuccess ? penaltyAmount : 0);
        const totalNetAmount = fleetAmount + (penaltyChargeSuccess ? (penaltyAmount - (penaltyAmount * platformFeePercentage / 100)) : 0);
        const totalPlatformFee = platformFee + (penaltyChargeSuccess ? (penaltyAmount * platformFeePercentage / 100) : 0);
        
        await driver.addTransaction({
          bookingId: booking._id,
          paymentIntentId: paymentIntentId,
          penaltyPaymentIntentId: penaltyPaymentIntent?.id || null,
          transferId: transfer?.id || null,
          penaltyTransferId: penaltyTransfer?.id || null,
          grossAmount: totalGrossAmount,
          netAmount: totalNetAmount,
          platformFee: totalPlatformFee,
          stripeFee: 0,
          status: (transfer && (!penaltyAmount || penaltyTransfer)) ? "completed" : "pending",
          date: new Date(),
        });

        console.log("Driver transaction recorded");
      }
    }

    // Return success even if transfer failed (payment was captured)
    let responseMessage = "Payment captured successfully";
    if (penaltyChargeSuccess) {
      responseMessage += ` and penalty of $${penaltyAmount} charged separately`;
    }
    if (transfer && (!penaltyAmount || penaltyTransfer)) {
      responseMessage += " and transferred to fleet";
    } else {
      responseMessage += ". Transfer to fleet is pending";
    }
    
    const totalAmountCharged = captureAmount + (penaltyChargeSuccess ? penaltyAmount : 0);
    const totalPlatformFee = platformFee + (penaltyChargeSuccess ? (penaltyAmount * platformFeePercentage / 100) : 0);
    const totalFleetAmount = fleetAmount + (penaltyChargeSuccess ? (penaltyAmount - (penaltyAmount * platformFeePercentage / 100)) : 0);
    
    res.status(200).send({
      success: true,
      paymentIntentId: paymentIntentId,
      penaltyPaymentIntentId: penaltyPaymentIntent?.id || null,
      status: capturedPayment.status,
      penaltyPaymentStatus: penaltyPaymentIntent?.status || null,
      amountCaptured: captureAmount,
      penaltyAmountCharged: penaltyChargeSuccess ? penaltyAmount : 0,
      totalAmountCharged: totalAmountCharged,
      calculatedAmount: calculatedAmount,
      authorizedAmount: authorizedAmount,
      penaltyChargedSeparately: penaltyChargeSuccess,
      platformFee: totalPlatformFee,
      fleetAmount: totalFleetAmount,
      transferId: transfer?.id || null,
      penaltyTransferId: penaltyTransfer?.id || null,
      transferPending: !(transfer && (!penaltyAmount || penaltyTransfer)),
      message: responseMessage,
      warning: (transferError || penaltyTransferError) ? "Some transfers will be processed when funds are available" : null,
      priceBreakdown: {
        baseFare: priceBreakdown.baseFare,
        timeCharge: priceBreakdown.timeCharge,
        distanceCharge: priceBreakdown.distanceCharge,
        tollCharge: priceBreakdown.tollCharge,
        penaltyCharge: priceBreakdown.penaltyCharge,
        minutes: priceBreakdown.minutes,
        miles: priceBreakdown.miles,
        carType: priceBreakdown.carType,
        penalties: priceBreakdown.penalties || null,
        penaltyChargedSeparately: penaltyChargeSuccess,
      },
    });
  } catch (error) {
    console.error("=== Payment Capture Error ===");
    console.error("Error Type:", error.constructor.name);
    console.error("Error Message:", error.message);
    console.error("Error Stack:", error.stack);
    
    if (error.response) {
      console.error("Stripe Error Response:", error.response);
    }

    // Update booking with failure
    if (bookingId) {
      try {
        await Booking.findByIdAndUpdate(bookingId, {
          "payment.status": "failed",
          "payment.failureReason": error.message,
        });
        console.log("Booking updated with failure status");
      } catch (updateError) {
        console.error("Error updating booking:", updateError);
      }
    }

    res.status(500).send({
      success: false,
      error: error.message,
      message: "Failed to capture payment",
      details: error.response?.data || null,
    });
  }
};

// Cancel Payment (release authorization hold or refund)
const cancelPayment = async (req, res) => {
  const { paymentIntentId, bookingId, cancelReason } = req.body;

  try {
    if (!paymentIntentId) {
      return res.status(400).send({
        success: false,
        message: "Payment Intent ID is required",
      });
    }

    let booking = null;
    if (bookingId) {
      booking = await Booking.findById(bookingId).select("customerRegion region currency payment");
    }
    const bookingRegion = getBookingRegion(booking, req.body.currency);
    const stripeClient = getStripeClientForRegion(bookingRegion);

    const paymentIntent = await stripeClient.paymentIntents.retrieve(paymentIntentId);

    // If payment hasn't been captured yet, cancel the authorization
    if (
      paymentIntent.status === "requires_capture" ||
      paymentIntent.status === "requires_confirmation"
    ) {
      const cancelledIntent = await stripeClient.paymentIntents.cancel(
        paymentIntentId
      );

      // Update booking
      if (bookingId) {
        await Booking.findByIdAndUpdate(bookingId, {
          "payment.status": "refunded",
          status: "cancelled",
          cancellation: {
            reason: cancelReason,
            timestamp: new Date(),
          },
        });
      }

      return res.status(200).send({
        success: true,
        paymentIntentId: paymentIntentId,
        status: cancelledIntent.status,
        message: "Payment authorization released successfully",
      });
    }

    // If payment was already captured, issue a refund
    if (paymentIntent.status === "succeeded") {
      const refund = await stripeClient.refunds.create({
        payment_intent: paymentIntentId,
      });

      // Update booking
      if (bookingId) {
        await Booking.findByIdAndUpdate(bookingId, {
          "payment.status": "refunded",
          "payment.refundAmount": refund.amount / 100,
          "payment.refundedAt": new Date(),
          status: "cancelled",
          cancellation: {
            reason: cancelReason,
            timestamp: new Date(),
          },
        });
      }

      return res.status(200).send({
        success: true,
        refundId: refund.id,
        status: refund.status,
        amountRefunded: refund.amount / 100,
        message: "Payment refunded successfully",
      });
    }

    return res.status(400).send({
      success: false,
      message: `Cannot cancel payment with status: ${paymentIntent.status}`,
    });
  } catch (error) {
    console.error("Error cancelling payment:", error);
    res.status(500).send({
      success: false,
      error: error.message,
      message: "Failed to cancel payment",
    });
  }
};

// Get payment history for driver
const getPaymentHistory = async (req, res) => {
  try {
    const { driverId } = req.body;

    const driver = await Driver.findById(driverId).select("transactions");

    if (!driver) {
      return res.status(404).send({
        success: false,
        message: "Driver not found",
      });
    }

    res.status(200).send({
      success: true,
      transactions: driver.transactions,
      totalEarnings: driver.totalEarnings,
    });
  } catch (error) {
    console.error("Error fetching payment history:", error);
    res.status(500).send({
      success: false,
      error: error.message,
    });
  }
};

// Get customer ID by email (helper endpoint)
const getCustomerId = async (req, res) => {
  try {
    const { email, region, currency } = req.body;

    if (!email) {
      return res.status(400).send({
        success: false,
        message: "Email is required",
      });
    }

    const stripeClient = getStripeClientForRegion(region || currency);
    const customers = await stripeClient.customers.list({
      email: email,
      limit: 1,
    });

    if (customers.data.length === 0) {
      return res.status(404).send({
        success: false,
        message: "Customer not found",
      });
    }

    res.status(200).send({
      success: true,
      customerId: customers.data[0].id,
    });
  } catch (error) {
    console.error("Error getting customer ID:", error);
    res.status(500).send({
      success: false,
      error: error.message,
    });
  }
};

module.exports = {
  saveDriverBankDetails,
  getDriverBankDetails,
  createPaymentIntent,
  capturePayment,
  cancelPayment,
  getPaymentHistory,
  getCustomerId,
};
