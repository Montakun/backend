// Public surface of the feedback module (people write to the admin about the site).
import { registerCronJob } from "../credit";
import { mailFeedback } from "./service";

registerCronJob("mail-feedback", mailFeedback);

export { adminFeedbackRoutes, feedbackRoutes } from "./routes";
