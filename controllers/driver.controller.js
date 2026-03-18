const Driver = require("../models/drivers.model");

// Get vehicle details
const getVehicleDetails = async (req, res) => {
  try {
    const driver = await Driver.findById(req.user._id);
    res.status(200).json({
      success: true,
      vehicleDetails: driver.vehicleDetails,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching vehicle details",
      error: error.message,
    });
  }
};

// Update vehicle details
const updateVehicleDetails = async (req, res) => {
  try {
    const { make, model, year, licensePlate } = req.body;

    const driver = await Driver.findByIdAndUpdate(
      req.user._id,
      {
        vehicleDetails: { make, model, year, licensePlate },
      },
      { new: true }
    );

    res.status(200).json({
      success: true,
      message: "Vehicle details updated successfully",
      vehicleDetails: driver.vehicleDetails,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error updating vehicle details",
      error: error.message,
    });
  }
};

// Get complete driver profile
const getDriverProfile = async (req, res) => {
  try {
    const driver = await Driver.findById(req.user._id)
      .select("-password")
      .populate("fleet", "businessName contactName email phone");
    
    if (!driver) {
      return res.status(404).json({
        success: false,
        message: "Driver not found",
      });
    }

    res.status(200).json({
      success: true,
      driver,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching driver profile",
      error: error.message,
    });
  }
};

module.exports = {
  getVehicleDetails,
  updateVehicleDetails,
  getDriverProfile,
};
