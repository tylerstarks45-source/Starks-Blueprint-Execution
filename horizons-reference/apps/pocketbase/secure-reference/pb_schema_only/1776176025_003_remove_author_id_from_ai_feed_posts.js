// Schema-only extraction candidate. Record/credential mutations were not copied.
// Review ordering and manual-review gaps before use.
migrate((app) => {
  const collection = app.findCollectionByNameOrId("ai_feed_posts");
  collection.fields.removeByName("author_id");
  return app.save(collection);
}, (app) => {

  const collection = app.findCollectionByNameOrId("ai_feed_posts");
  collection.fields.add(new TextField({
    name: "author_id",
    required: true
  }));
  return app.save(collection);
})