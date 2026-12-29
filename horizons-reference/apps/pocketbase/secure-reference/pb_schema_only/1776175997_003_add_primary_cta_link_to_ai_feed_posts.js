// Schema-only extraction candidate. Record/credential mutations were not copied.
// Review ordering and manual-review gaps before use.
migrate((app) => {
  const collection = app.findCollectionByNameOrId("ai_feed_posts");

  const existing = collection.fields.getByName("primary_cta_link");
  if (existing) {
    if (existing.type === "text") {
      return; // field already exists with correct type, skip
    }
    collection.fields.removeByName("primary_cta_link"); // exists with wrong type, remove first
  }

  collection.fields.add(new TextField({
    name: "primary_cta_link",
    required: true
  }));

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("ai_feed_posts");
  collection.fields.removeByName("primary_cta_link");
  return app.save(collection);
})