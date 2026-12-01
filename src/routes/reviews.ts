import { isValidBody, isValidRating } from "../domain/review-policy.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Review } from "../storage/types.js";

export function registerReviews(app: App, storage: Storage): void {
  app.post("/reviews", (req, res) => {
    const body = req.body as Partial<Review> | undefined;
    if (typeof body?.sku !== "string") {
      return res.status(400).json({ message: "sku is required" });
    }
    if (!storage.products.findBySku(body.sku)) {
      return res.status(404).json({ message: "product not found" });
    }
    if (typeof body.userId !== "string" || !storage.users.findById(body.userId)) {
      return res.status(404).json({ message: "user not found" });
    }
    if (!isValidRating(body.rating)) {
      return res.status(400).json({ message: "rating must be 1 to 5" });
    }
    if (!isValidBody(body.body)) {
      return res.status(400).json({ message: "body is empty or too long" });
    }
    const review: Review = {
      id: `rev-${storage.reviews.findAll().length + 1}`,
      sku: body.sku,
      userId: body.userId,
      rating: body.rating,
      body: body.body,
    };
    storage.reviews.save(review);
    res.status(201).json(review);
  });

  app.get("/reviews/:id", (req, res) => {
    const review = storage.reviews.findById(req.params.id!);
    if (!review) {
      return res.status(404).json({ message: "review not found" });
    }
    res.status(200).json(review);
  });
}
