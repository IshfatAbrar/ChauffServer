/**
 * Pricing utility for calculating ride costs based on car type, time, distance, and tolls
 */

// Penalty configuration
const PENALTY_CONFIG = {
  freeWaitTimeMinutes: 10, // Free waiting time before penalty applies
  penaltyPerMinute: 0.5, // Penalty fee per minute overtime
};

// Car type pricing structure
const CAR_PRICING = {
  "Chauff X": {
    baseFare: 2.5,
    perMinute: 0.25,
    perMile: 1.1,
    seats: 4,
    description: "Affordable, Everyday rides",
  },
  Comfort: {
    baseFare: 3.5,
    perMinute: 0.35,
    perMile: 1.6,
    seats: 4,
    description: "Newer cars with extra legroom",
  },
  "Chauff XL": {
    baseFare: 4.0,
    perMinute: 0.4,
    perMile: 1.9,
    seats: 6,
    description: "Affordable rides for groups up to 6",
  },
  Black: {
    baseFare: 2.5,
    perMinute: 0.25,
    perMile: 1.1,
    seats: 4,
    description: "Affordable, Everyday rides",
  },
};

/**
 * Parse distance string/number and convert to miles
 * Handles formats like "5.2 km", "5.2km", "5.2", or number 5.2
 * IMPORTANT: By default, assumes distance is in kilometers (as calculated by frontend)
 * @param {String|Number} distanceStr - Distance string or number (e.g., "5.2 km", "5.2", or 5.2)
 * @returns {Number} - Distance in miles
 */
function parseDistanceToMiles(distanceStr) {
  if (!distanceStr) {
    return 0;
  }

  // Handle both string and number inputs
  let distanceValue;
  let isString = typeof distanceStr === "string";

  if (isString) {
    // Extract number from string (handles "5.2 km", "5.2km", "5.2", etc.)
    const match = distanceStr.match(/(\d+\.?\d*)/);
    if (!match) {
      return 0;
    }
    distanceValue = parseFloat(match[1]);
  } else {
    // It's already a number
    distanceValue = parseFloat(distanceStr);
    if (isNaN(distanceValue)) {
      return 0;
    }
  }

  // Check if explicitly marked as miles
  if (
    isString &&
    (distanceStr.toLowerCase().includes("mi") ||
      distanceStr.toLowerCase().includes("mile"))
  ) {
    // Already in miles, return as is
    return distanceValue;
  }

  // By default, assume distance is in kilometers (as per frontend calculation)
  // Convert km to miles (1 km = 0.621371 miles)
  return distanceValue * 0.621371;
}

/**
 * Calculate actual ride duration in minutes from timeline
 * Returns exact decimal minutes (not rounded up)
 * @param {Object} timeline - Timeline object with start and stop times
 * @returns {Number} - Duration in minutes (exact decimal, e.g., 0.533 for 32 seconds)
 */
function calculateDurationMinutes(timeline) {
  if (!timeline || !timeline.start || !timeline.stop) {
    return 0;
  }

  try {
    const startTime = new Date(timeline.start);
    const stopTime = new Date(timeline.stop);

    if (isNaN(startTime.getTime()) || isNaN(stopTime.getTime())) {
      return 0;
    }

    const durationMs = stopTime.getTime() - startTime.getTime();
    if (durationMs < 0) {
      return 0;
    }

    // Convert milliseconds to exact decimal minutes (not rounded)
    // e.g., 32000ms = 0.533 minutes (32 seconds)
    return durationMs / (1000 * 60);
  } catch (error) {
    console.error("Error calculating duration:", error);
    return 0;
  }
}

/**
 * Calculate penalty for waiting time between arrive and start
 * Penalty applies if wait time > 10 minutes
 * @param {Object} timeline - Timeline object with arrive and start times
 * @returns {Object} - { penaltyMinutes, penaltyCharge }
 */
function calculateArrivalPenalty(timeline) {
  if (!timeline || !timeline.arrive || !timeline.start) {
    return { penaltyMinutes: 0, penaltyCharge: 0 };
  }

  try {
    const arriveTime = new Date(timeline.arrive);
    const startTime = new Date(timeline.start);

    if (isNaN(arriveTime.getTime()) || isNaN(startTime.getTime())) {
      return { penaltyMinutes: 0, penaltyCharge: 0 };
    }

    const waitTimeMs = startTime.getTime() - arriveTime.getTime();
    if (waitTimeMs < 0) {
      return { penaltyMinutes: 0, penaltyCharge: 0 };
    }

    const waitTimeMinutes = waitTimeMs / (1000 * 60);
    const freeMinutes = PENALTY_CONFIG.freeWaitTimeMinutes;

    if (waitTimeMinutes <= freeMinutes) {
      return { penaltyMinutes: 0, penaltyCharge: 0 };
    }

    const overtimeMinutes = waitTimeMinutes - freeMinutes;
    const penaltyCharge = overtimeMinutes * PENALTY_CONFIG.penaltyPerMinute;

    return {
      penaltyMinutes: Math.round(overtimeMinutes * 100) / 100,
      penaltyCharge: Math.round(penaltyCharge * 100) / 100,
      totalWaitMinutes: Math.round(waitTimeMinutes * 100) / 100,
    };
  } catch (error) {
    console.error("Error calculating arrival penalty:", error);
    return { penaltyMinutes: 0, penaltyCharge: 0 };
  }
}

/**
 * Calculate penalties for stopover waiting times
 * Penalty applies if waiting time at any stopover > 10 minutes
 * @param {Array} waypoints - Array of waypoint objects with arrival and departure times
 * @returns {Object} - { totalPenaltyMinutes, totalPenaltyCharge, waypointPenalties }
 */
function calculateStopoverPenalties(waypoints) {
  if (!waypoints || !Array.isArray(waypoints) || waypoints.length === 0) {
    return {
      totalPenaltyMinutes: 0,
      totalPenaltyCharge: 0,
      waypointPenalties: [],
    };
  }

  const freeMinutes = PENALTY_CONFIG.freeWaitTimeMinutes;
  let totalPenaltyMinutes = 0;
  let totalPenaltyCharge = 0;
  const waypointPenalties = [];

  waypoints.forEach((waypoint, index) => {
    if (!waypoint.arrival || !waypoint.departure) {
      return;
    }

    try {
      const arrivalTime = new Date(waypoint.arrival);
      const departureTime = new Date(waypoint.departure);

      if (isNaN(arrivalTime.getTime()) || isNaN(departureTime.getTime())) {
        return;
      }

      const waitTimeMs = departureTime.getTime() - arrivalTime.getTime();
      if (waitTimeMs < 0) {
        return;
      }

      const waitTimeMinutes = waitTimeMs / (1000 * 60);

      if (waitTimeMinutes > freeMinutes) {
        const overtimeMinutes = waitTimeMinutes - freeMinutes;
        const penaltyCharge = overtimeMinutes * PENALTY_CONFIG.penaltyPerMinute;

        totalPenaltyMinutes += overtimeMinutes;
        totalPenaltyCharge += penaltyCharge;

        waypointPenalties.push({
          waypointIndex: index,
          waitTimeMinutes: Math.round(waitTimeMinutes * 100) / 100,
          penaltyMinutes: Math.round(overtimeMinutes * 100) / 100,
          penaltyCharge: Math.round(penaltyCharge * 100) / 100,
        });
      }
    } catch (error) {
      console.error(`Error calculating penalty for waypoint ${index}:`, error);
    }
  });

  return {
    totalPenaltyMinutes: Math.round(totalPenaltyMinutes * 100) / 100,
    totalPenaltyCharge: Math.round(totalPenaltyCharge * 100) / 100,
    waypointPenalties,
  };
}

/**
 * Calculate the total price for a ride
 * Formula: Base Fare + (Per Minute × Minutes) + (Per Mile × Miles) + Tolls + Penalties
 *
 * @param {Object} booking - Booking object with selectedCar, timeline, distance, toll
 * @returns {Object} - Price breakdown: { totalPrice, baseFare, timeCharge, distanceCharge, tollCharge, penaltyCharge, minutes, miles }
 */
function calculateRidePrice(booking) {
  const carType = booking.selectedCar || booking.type || "Chauff X";
  const pricing = CAR_PRICING[carType];

  if (!pricing) {
    console.warn(`Unknown car type: ${carType}. Using default pricing.`);
    // Use Chauff X as default
    return calculateRidePrice({
      ...booking,
      selectedCar: "Chauff X",
    });
  }

  const timeline = booking.timeline || {};

  // Calculate duration in minutes
  const minutes = calculateDurationMinutes(timeline);

  // Parse distance and convert to miles
  // Handle both string and number formats - distance is stored in kilometers
  const distanceValue = booking.distance || 0;
  const miles = parseDistanceToMiles(distanceValue);

  // Log for debugging
  console.log(
    `Distance conversion: ${distanceValue} (km) → ${miles.toFixed(2)} (miles)`
  );

  // Get toll amount (default to 0)
  const toll = booking.toll || 0;

  // Calculate charges
  const baseFare = pricing.baseFare;
  const timeCharge = minutes * pricing.perMinute;
  const distanceCharge = miles * pricing.perMile;
  const tollCharge = toll;

  // Calculate penalties
  const arrivalPenalty = calculateArrivalPenalty(timeline);
  const stopoverPenalties = calculateStopoverPenalties(
    timeline.waypoints || []
  );
  const totalPenaltyCharge =
    arrivalPenalty.penaltyCharge + stopoverPenalties.totalPenaltyCharge;

  // Calculate total
  const totalPrice =
    baseFare + timeCharge + distanceCharge + tollCharge + totalPenaltyCharge;

  return {
    totalPrice: Math.round(totalPrice * 100) / 100, // Round to 2 decimal places
    baseFare,
    timeCharge: Math.round(timeCharge * 100) / 100,
    distanceCharge: Math.round(distanceCharge * 100) / 100,
    tollCharge,
    penaltyCharge: Math.round(totalPenaltyCharge * 100) / 100,
    minutes: Math.round(minutes * 100) / 100, // Round to 2 decimal places for display
    miles: Math.round(miles * 100) / 100,
    carType,
    pricing,
    penalties: {
      arrivalPenalty: {
        penaltyMinutes: arrivalPenalty.penaltyMinutes,
        penaltyCharge: arrivalPenalty.penaltyCharge,
        totalWaitMinutes: arrivalPenalty.totalWaitMinutes || 0,
      },
      stopoverPenalties: stopoverPenalties,
    },
  };
}

/**
 * Get pricing information for a car type
 * @param {String} carType - Car type name
 * @returns {Object|null} - Pricing information or null if not found
 */
function getCarPricing(carType) {
  return CAR_PRICING[carType] || null;
}

/**
 * Get all available car types
 * @returns {Array} - Array of car type names
 */
function getAvailableCarTypes() {
  return Object.keys(CAR_PRICING);
}

module.exports = {
  CAR_PRICING,
  PENALTY_CONFIG,
  calculateRidePrice,
  parseDistanceToMiles,
  calculateDurationMinutes,
  calculateArrivalPenalty,
  calculateStopoverPenalties,
  getCarPricing,
  getAvailableCarTypes,
};
