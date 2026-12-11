-- A/B results join exposures to checkouts by visitor.
CREATE INDEX "Checkout_visitorId_idx" ON "Checkout"("visitorId");
