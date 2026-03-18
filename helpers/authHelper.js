const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const Driver = require("../models/drivers.model");

//HASH FUNCTION
exports.hashPassword = (password) => {
  return new Promise((resolve, reject) => {
    bcrypt.genSalt(10, (err, salt) => {
      if (err) {
        reject(err);
      }
      bcrypt.hash(password, salt, (err, hash) => {
        if (err) {
          reject(err);
        }
        resolve(hash);
      });
    });
  });
};

// COMPARE || DECRYPT FUNCITON
exports.comparePassword = (password, hashed) => {
  return bcrypt.compare(password, hashed);
};

// JWT MIDDLEWARE
exports.requireSignIn = async (req, res, next) => {
  try {
    console.log("=== JWT Middleware Debug ===");
    console.log("Authorization header:", req.headers.authorization);

    const token = req.headers.authorization?.split(" ")[1];
    console.log(
      "Extracted token:",
      token ? `${token.substring(0, 20)}...` : "null"
    );

    if (!token) {
      console.log("No token provided");
      return res.status(401).json({
        success: false,
        message: "Authorization token required",
      });
    }

    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || "your-secret-key"
    );
    console.log("Token decoded successfully, driver ID:", decoded._id);

    const driver = await Driver.findById(decoded._id);
    console.log("Driver found:", driver ? "yes" : "no");

    if (!driver) {
      console.log("Driver not found in database");
      return res.status(401).json({
        success: false,
        message: "Driver not found",
      });
    }

    req.user = driver;
    console.log("Authentication successful");
    next();
  } catch (error) {
    console.log("JWT verification failed:", error.message);
    return res.status(401).json({
      success: false,
      message: "Invalid token",
      error: error.message,
    });
  }
};
