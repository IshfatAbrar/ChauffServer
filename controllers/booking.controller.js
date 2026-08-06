const Booking = require("../models/bookings.model");
const Driver = require("../models/drivers.model");
const { calculateRidePrice } = require("../utils/pricing.utils");

const bookingController = async (req, res) => {
  try {
    const { longitude, latitude, driverID } = req.body;

    if (!driverID) {
      return res.status(400).send({ success: false, message: "driverID is required" });
    }

    // Resolve this driver's fleet to apply the assignment window filter
    const driver = await Driver.findById(driverID).select("fleet").lean();
    const fleetId = driver?.fleet || null;

    const now = new Date();

    // Visibility filter:
    // - booking is in this fleet's active exclusive window, OR
    // - booking has no assigned fleet / window has expired (open to all)
    const assignmentFilter = fleetId
      ? {
          $or: [
            { assignedFleet: fleetId, assignedFleetExpiry: { $gt: now } },
            { assignedFleet: null },
            { assignedFleet: { $exists: false } },
          ],
        }
      : { $or: [{ assignedFleet: null }, { assignedFleet: { $exists: false } }] };

    const bookingsRaw = await Booking.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          distanceField: "distanceFromUser",
          spherical: true,
          query: {
            status: "requested",
            ...assignmentFilter,
          },
        },
      },
    ]);

    const currentTime = new Date();

    const bookingsWithTimeRemaining = bookingsRaw
      .map((booking) => {
        try {
          const bookingTime = new Date(booking.time);

          if (isNaN(bookingTime.getTime())) {
            return null;
          }

          const timeRemaining = bookingTime.getTime() - currentTime.getTime();

          if (timeRemaining <= 0) {
            return null;
          }

          // Flag whether this booking is in this fleet's exclusive window
          const isExclusive =
            fleetId &&
            booking.assignedFleet?.toString() === fleetId.toString() &&
            booking.assignedFleetExpiry &&
            new Date(booking.assignedFleetExpiry) > now;

          return {
            ...booking,
            timeRemaining,
            isExclusive: !!isExclusive,
            windowExpiresAt: isExclusive ? booking.assignedFleetExpiry : null,
          };
        } catch (error) {
          console.error("Error parsing booking time:", error);
          return null;
        }
      })
      .filter((booking) => booking !== null);

    const bookings = bookingsWithTimeRemaining
      .map((booking) => {
        const normalizedDistance = Math.min(booking.distanceFromUser / 50000, 1.0);
        const timeRemainingHours = Math.min(booking.timeRemaining / (1000 * 60 * 60), 24);
        // Exclusive rides float to the top of the list
        const exclusiveBonus = booking.isExclusive ? -999 : 0;
        const combinedScore = normalizedDistance * 0.4 + timeRemainingHours * 0.6 + exclusiveBonus;

        return { ...booking, combinedScore };
      })
      .sort((a, b) => a.combinedScore - b.combinedScore)
      .map(({ timeRemaining, combinedScore, assignedFleet, assignedFleetExpiry, assignedFleetQueue, ...booking }) => booking);
    // assignedFleet / assignedFleetExpiry are internal; isExclusive + windowExpiresAt are kept for the app UI

    res.status(200).send({
      success: true,
      message: "Fetch Successful",
      bookings,
    });
  } catch (error) {
    console.log("Booking aggregation error:", error);
    return res.status(500).send({
      success: false,
      message: "Error in Booking API",
      error: error.message,
    });
  }
};

// //
// Accept Booking
// //

const acceptBookingController = async (req, res) => {
  try {
    const { driverID, bookingID } = req.body;

    if (!driverID || !bookingID) {
      return res.status(400).send({ success: false, message: "driverID and bookingID are required" });
    }

    // Resolve this driver's fleet
    const driver = await Driver.findById(driverID).select("fleet").lean();
    if (!driver) {
      return res.status(404).send({ success: false, message: "Driver not found" });
    }
    const fleetId = driver.fleet;

    const booking = await Booking.findById(bookingID);
    if (!booking) {
      return res.status(404).send({ success: false, message: "Booking not found" });
    }

    if (booking.status !== "requested") {
      return res.status(409).send({ success: false, message: "Could not accept ride — no longer available" });
    }

    // Enforce fleet assignment window
    const now = new Date();
    const hasActiveWindow =
      booking.assignedFleet &&
      fleetId &&
      booking.assignedFleet.toString() === fleetId.toString() &&
      booking.assignedFleetExpiry &&
      booking.assignedFleetExpiry > now;

    const isOpenToAll =
      !booking.assignedFleet ||
      !booking.assignedFleetExpiry ||
      booking.assignedFleetExpiry <= now;

    if (!hasActiveWindow && !isOpenToAll) {
      return res.status(403).send({
        success: false,
        message: "This ride is currently reserved for another fleet. Please wait for it to become available.",
      });
    }

    // Record acceptance in the audit history
    booking.fleetAssignmentHistory.push({
      fleet: fleetId,
      assignedAt: booking.assignedFleetExpiry
        ? new Date(booking.assignedFleetExpiry.getTime() - 8 * 60 * 1000)
        : new Date(),
      expiredAt: now,
      reason: "accepted",
    });

    // Clear the exclusive window — no longer needed once accepted
    booking.assignedFleet = null;
    booking.assignedFleetExpiry = null;

    booking.chauffeur = driverID;
    booking.status = "accepted";
    booking.statusHistory.push({ status: "requested", timestamp: now, updatedBy: "driver" });

    const result = await booking.save();

    res.status(200).send({
      success: true,
      message: "Accepted Successfully",
      result,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in AcceptBooking API",
      error,
    });
  }
};

const cancelBookingController = async (req, res) => {
  try {
    const { driverID, bookingID } = req.body;

    const result = await Booking.findOneAndUpdate(
      {
        _id: bookingID,
        chauffeur: driverID,
        status: "accepted",
      },
      {
        $unset: { chauffeur: "" }, // Remove the rider field
        $set: { status: "requested" }, // Update the status field
      },
      { new: true } // Return the updated document
    );

    if (!result) {
      // If result is null (no document found to update)
      return res.status(500).send({
        success: false,
        message: "Could not cancel ride",
      });
    }

    res.status(200).send({
      success: true,
      message: "Removed from your timeline",
      result,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in CancelBooking API",
      error,
    });
  }
};

const completeBookingController = async (req, res) => {
  try {
    const { driverID, bookingID } = req.body;

    const booking = await Booking.findOne({
      _id: bookingID,
      chauffeur: driverID,
      status: { $in: ["accepted", "in_progress"] },
    });

    if (!booking) {
      return res.status(409).send({
        success: false,
        message: "Could not end ride",
      });
    }

    const now = new Date();
    const update = {
      status: "completed",
      completedAt: booking.completedAt || now,
      expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    };

    try {
      const priceBreakdown = calculateRidePrice(booking);
      if (priceBreakdown?.totalPrice != null) {
        update.price = priceBreakdown.totalPrice;
        update["payment.priceBreakdown"] = {
          baseFare: priceBreakdown.baseFare,
          timeCharge: priceBreakdown.timeCharge,
          distanceCharge: priceBreakdown.distanceCharge,
          tollCharge: priceBreakdown.tollCharge,
          penaltyCharge: priceBreakdown.penaltyCharge,
          minutes: priceBreakdown.minutes,
          miles: priceBreakdown.miles,
          carType: priceBreakdown.carType,
          penalties: priceBreakdown.penalties || null,
        };
      }
    } catch (pricingError) {
      console.warn("Could not calculate final fare on complete:", pricingError);
    }

    const paymentIntentId = booking.payment?.paymentIntentId;
    const paymentStatus = booking.payment?.status;
    if (
      paymentIntentId &&
      paymentStatus !== "completed" &&
      paymentStatus !== "refunded"
    ) {
      update["payment.status"] = "processing";
    }

    const result = await Booking.findOneAndUpdate(
      { _id: bookingID },
      { $set: update },
      { new: true, runValidators: true }
    );

    res.status(200).send({
      success: true,
      message: "Ride completed successfully",
      paymentPending: Boolean(paymentIntentId && paymentStatus !== "completed"),
      result,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in CompleteBooking API",
      error,
    });
  }
};

const fetchAcceptedBookingController = async (req, res) => {
  try {
    const { _id } = req.body;

    const bookings = await Booking.find({
      chauffeur: _id,
      status: "accepted",
    })
      .sort({ createdAt: 1 }) // Sort by creation time (ascending - earliest first)
      .lean(); // Use lean() for better performance

    // Sort by actual pickup time in JavaScript for proper chronological order
    const sortedBookings = (bookings || []).sort((a, b) => {
      try {
        const timeA = new Date(a.time).getTime();
        const timeB = new Date(b.time).getTime();
        return timeA - timeB; // Ascending order (earliest first)
      } catch (error) {
        // If date parsing fails, maintain original order
        return 0;
      }
    });

    // Always return 200 with bookings array (even if empty)
    res.status(200).send({
      success: true,
      message: "Fetch Successful",
      bookings: sortedBookings,
    });
  } catch (error) {
    console.log("Error in fetchAcceptedBookingController:", error);
    return res.status(500).send({
      success: false,
      message: "Error in FetchAcceptedBooking API",
      error: error.message,
    });
  }
};

const fetchCompletedBookingController = async (req, res) => {
  try {
    const { _id } = req.body;

    const bookings = await Booking.find({
      chauffeur: _id,
      // Backward compatible in case old records used "complete"
      status: { $in: ["completed", "complete"] },
    });
    if (bookings.length == 0) {
      return res.status(500).send({
        success: false,
        message: "No booking found",
      });
    }
    res.status(200).send({
      success: true,
      message: "Fetch Successful",
      bookings,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in FetchAcceptedBooking API",
      error,
    });
  }
};

const updateTimelineController = async (req, res) => {
  try {
    const { bookingID, timeline } = req.body;

    if (!bookingID) {
      return res.status(400).send({
        success: false,
        message: "bookingID is required",
      });
    }

    const booking = await Booking.findById(bookingID).select("timeline");
    if (!booking) {
      return res.status(404).send({
        success: false,
        message: "Booking not found",
      });
    }

    // Allow clearing the timeline (used by force-stop / reset flows)
    const isClearingTimeline =
      !timeline ||
      (typeof timeline === "object" && Object.keys(timeline).length === 0);

    // Enforce: arrive must be before start.
    // - If the incoming payload tries to set start, ensure either:
    //   - arrive is already stored, OR
    //   - arrive is included in the same payload, OR
    //   - start was already stored (backward compatibility)
    if (!isClearingTimeline && timeline?.start) {
      const existingArrive = booking.timeline?.arrive;
      const existingStart = booking.timeline?.start;
      const incomingArrive = timeline?.arrive;

      if (!existingStart && !existingArrive && !incomingArrive) {
        return res.status(400).send({
          success: false,
          message: "Please mark arrive before starting the ride.",
        });
      }
    }

    const mergedTimeline = isClearingTimeline
      ? {}
      : {
          ...(booking.timeline?.toObject?.() || booking.timeline || {}),
          ...(timeline || {}),
        };

    const result = await Booking.findOneAndUpdate(
      { _id: bookingID },
      { $set: { timeline: mergedTimeline } },
      { new: true } // Return the updated document
    );

    if (!result) {
      return res.status(500).send({
        success: false,
        message: "Could not update timeline",
      });
    }

    res.status(200).send({
      success: true,
      message: "Timeline updated successfully",
      result,
    });
  } catch (error) {
    console.error("Error updating timeline:", error);
    return res.status(500).send({
      success: false,
      message: "Error in updateTimeline API",
      error,
    });
  }
};

const getTimelineController = async (req, res) => {
  try {
    const { bookingID } = req.body;

    // Find the booking by its ID and retrieve only the timeline field
    const booking = await Booking.findById(bookingID).select("timeline");

    if (!booking) {
      return res.status(404).send({
        success: false,
        message: "Timeline not found",
      });
    }

    res.status(200).send({
      success: true,
      message: "Timeline retrieved successfully",
      timeline: booking.timeline,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in getTimeline API",
      error,
    });
  }
};

module.exports = {
  bookingController,
  acceptBookingController,
  cancelBookingController,
  completeBookingController,
  fetchAcceptedBookingController,
  updateTimelineController,
  getTimelineController,
  fetchCompletedBookingController,
};
