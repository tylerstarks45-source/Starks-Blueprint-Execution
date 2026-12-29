// Schema-only extraction candidate. Record/credential mutations were not copied.
// Review ordering and manual-review gaps before use.
migrate((app) => {
  const collection = app.findCollectionByNameOrId("ai_feed_posts");

  const existing = collection.fields.getByName("likes_count");
  if (existing) {
    if (existing.type === "number") {
      return; // field already exists with correct type, skip
    }
    collection.fields.removeByName("likes_count"); // exists with wrong type, remove first
  }

  collection.fields.add(new NumberField({
    name: "likes_count",
    required: false
  }));

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("ai_feed_posts");
  collection.fields.removeByName("likes_count");
  return app.save(collection);
})