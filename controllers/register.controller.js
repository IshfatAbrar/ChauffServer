const { hashPassword } = require("../helpers/authHelper");
const Driver = require("../models/drivers.model");
const Fleet = require("../models/fleet.model");

const registerController = async (req, res) => {
  try {
    const { email, password, name, phone, fleetId } = req.body;

    if (!email) {
      return res.status(400).send({
        success: false,
        message: "email is required",
      });
    }

    if (!name) {
      return res.status(400).send({
        success: false,
        message: "name is required",
      });
    }

    if (!phone) {
      return res.status(400).send({
        success: false,
        message: "phone is required",
      });
    }

    if (!password || password.length < 6) {
      return res.status(400).send({
        success: false,
        message: "password is required and 6 chararctes long",
      });
    }

    if (!fleetId) {
      return res.status(400).send({
        success: false,
        message: "fleet selection is required",
      });
    }

    // Verify fleet exists
    const fleet = await Fleet.findById(fleetId);
    if (!fleet) {
      return res.status(404).send({
        success: false,
        message: "Selected fleet not found",
      });
    }

    //existing user
    const existingUser = await Driver.findOne({ email });
    if (existingUser) {
      return res.status(500).send({
        success: false,
        message: "User already exists",
      });
    }

    //hash password

    const hashedPassword = await hashPassword(password);

    //save driver

    const driver = await Driver({
      name,
      email,
      phone,
      password: hashedPassword,
      fleet: fleetId,
    }).save();

    // Add driver to fleet's drivers array
    fleet.drivers.push(driver._id);
    await fleet.save();

    res.status(201).send({
      success: true,
      message: "Registration is successful. Please login",
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Error in Register API",
      error,
    });
  }
};

module.exports = { registerController };
