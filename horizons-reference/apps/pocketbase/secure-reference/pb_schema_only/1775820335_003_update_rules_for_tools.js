// Schema-only extraction candidate. Record/credential mutations were not copied.
// Review ordering and manual-review gaps before use.
migrate((app) => {
  const collection = app.findCollectionByNameOrId("tools");
  collection.listRule = "";
  collection.viewRule = "";
  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("tools");
  collection.listRule = "";
  collection.viewRule = "";
  return app.save(collection);
})