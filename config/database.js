const mongoose = require("mongoose");
const colors = require("colors");

const dropStaleIndexes = async () => {
  try {
    await mongoose.connection.collection("drivers").dropIndex("licenseNumber_1");
    console.log("Dropped stale licenseNumber_1 index".bgYellow.black);
  } catch (err) {
    if (err.code !== 27) console.warn("Could not drop licenseNumber_1 index:", err.message);
  }
};

const connectMongoDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log("Connected to DATABASE".bgBlue.white);
    await dropStaleIndexes();
  } catch (error) {
    console.log(`error connection to DB: ${error}`.bgRed.white);
  }
};

module.exports = connectMongoDB;
