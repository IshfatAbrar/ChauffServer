const Booking = require("../models/bookings.model");

const bookingController = async (req, res) => {
  try {
    const { longitude, latitude } = req.body;

    // Get current time for time remaining calculation
    const currentTime = new Date();

    // Use aggregation pipeline to get distance-sorted results
    // We'll process date parsing in JavaScript since MongoDB can't parse the Date.toString() format
    const bookingsRaw = await Booking.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          distanceField: "distanceFromUser", // Distance from user location to pickup point (in meters)
          spherical: true,
          query: {
            status: "requested",
          },
        },
      },
    ]);

    // Process bookings in JavaScript to handle date parsing
    const bookingsWithTimeRemaining = bookingsRaw
      .map((booking) => {
        try {
          // Parse the time string (handles JavaScript Date.toString() format)
          const bookingTime = new Date(booking.time);
          
          // Check if date is valid
          if (isNaN(bookingTime.getTime())) {
            return null; // Invalid date, skip this booking
          }

          // Calculate time remaining in milliseconds
          const timeRemaining = bookingTime.getTime() - currentTime.getTime();

          // Only include future bookings
          if (timeRemaining <= 0) {
            return null; // Past booking, skip
          }

          return {
            ...booking,
            timeRemaining, // in milliseconds
          };
        } catch (error) {
          console.error("Error parsing booking time:", error);
          return null; // Skip this booking if date parsing fails
        }
      })
      .filter((booking) => booking !== null); // Remove null entries

    // Calculate normalized scores and sort
    const bookings = bookingsWithTimeRemaining
      .map((booking) => {
        // Normalize distance (assuming max reasonable distance is 50km = 50000m)
        const normalizedDistance = Math.min(booking.distanceFromUser / 50000, 1.0);

        // Normalize time remaining (in hours)
        const timeRemainingHours = Math.min(booking.timeRemaining / (1000 * 60 * 60), 24);

        // Combined score: weight distance 40% and time 60%
        const combinedScore = normalizedDistance * 0.4 + timeRemainingHours * 0.6;

        return {
          ...booking,
          combinedScore,
        };
      })
      .sort((a, b) => a.combinedScore - b.combinedScore) // Sort by combined score (ascending)
      .map(({ timeRemaining, combinedScore, ...booking }) => {
        // Remove calculation fields, keep distanceFromUser
        return booking;
      });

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

    const result = await Booking.findOneAndUpdate(
      {
        _id: bookingID,
        status: "requested",
      },
      { $set: { chauffeur: driverID, status: "accepted" } }
    );
    if (!result) {
      // If result is null (no document found to update)
      return res.status(500).send({
        success: false,
        message: "Could not accept ride",
      });
    }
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

    const result = await Booking.findOneAndUpdate(
      {
        _id: bookingID,
        chauffeur: driverID,
        status: "accepted",
      },
      {
        $set: { status: "completed" }, // Update the status field (must match model enum)
      },
      { new: true, runValidators: true } // Return the updated document + validate enum
    );

    if (!result) {
      // If result is null (no document found to update)
      return res.status(500).send({
        success: false,
        message: "Could not end ride",
      });
    }

    res.status(200).send({
      success: true,
      message: "Ride completed successfully",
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
