const express = require("express");
const {
  bookingController,
  acceptBookingController,
  fetchAcceptedBookingController,
  cancelBookingController,
  updateTimelineController,
  getTimelineController,
  completeBookingController,
  fetchCompletedBookingController,
} = require("../controllers/booking.controller");

//router object
const router = express.Router();

//routes

//get bookings
router.post("/getbookings", bookingController);
router.post("/getacceptedbookings", fetchAcceptedBookingController);
router.post("/getcompletedbookings", fetchCompletedBookingController);
router.post("/gettimeline", getTimelineController);
router.put("/acceptbookings", acceptBookingController);
router.put("/cancelbookings", cancelBookingController);
router.post("/completebookings", completeBookingController);
router.put("/updatetimeline", updateTimelineController);

module.exports = router;
