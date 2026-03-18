const express = require("express");
const { registerController } = require("../controllers/register.controller");
const { loginController } = require("../controllers/login.controller");
const {
  getVehicleDetails,
  updateVehicleDetails,
  getDriverProfile,
} = require("../controllers/driver.controller");
const { requireSignIn } = require("../helpers/authHelper");

//router object
const router = express.Router();

//routes
//register
router.post("/register", registerController);
//signup
router.post("/login", loginController);
// vehicle routes
router.get("/vehicle", requireSignIn, getVehicleDetails);
router.put("/vehicle", requireSignIn, updateVehicleDetails);
// profile route
router.get("/profile", requireSignIn, getDriverProfile);

module.exports = router;
