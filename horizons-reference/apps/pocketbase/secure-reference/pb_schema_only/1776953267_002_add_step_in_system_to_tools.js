// Schema-only extraction candidate. Record/credential mutations were not copied.
// Review ordering and manual-review gaps before use.
migrate((app) => {
  const collection = app.findCollectionByNameOrId("tools");

  const existing = collection.fields.getByName("step_in_system");
  if (existing) {
    if (existing.type === "json") {
      return; // field already exists with correct type, skip
    }
    collection.fields.removeByName("step_in_system"); // exists with wrong type, remove first
  }

  collection.fields.add(new JSONField({
    name: "step_in_system",
    required: false
  }));

  return app.save(collection);
}, (app) => {
  try {
    const collection = app.findCollectionByNameOrId("tools");
    collection.fields.removeByName("step_in_system");
    return app.save(collection);
  } catch (e) {
    if (e.message.includes("no rows in result set")) {
      console.log("Collection not found, skipping revert");
      return;
    }
    throw e;
  }
})