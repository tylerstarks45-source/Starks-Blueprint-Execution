// Optional clearly synthetic fixture records for disposable reference validation.
// These records do not represent real people, real accounts, real customers, real revenue, or reusable credentials.
migrate((app) => {
  if ($os.getenv("PB_REFERENCE_SEED_SYNTHETIC") !== "true") return;

  function create(collectionName, values) {
    const collection = app.findCollectionByNameOrId(collectionName);
    const record = new Record(collection);
    for (const key of Object.keys(values)) {
      record.set(key, values[key]);
    }
    app.save(record);
    return record;
  }

  create("tools", {
    name: "SYNTHETIC Reference Tool",
    description: "Synthetic schema-validation tool record with no external account, customer, or credential binding.",
    full_description: "Clearly synthetic fixture used only to validate disposable reference workflows.",
    target_audience: "Synthetic validation users",
    category: "AI Software",
    verified_use_case: false,
    status: "ACTIVE",
    system_tags: ["synthetic", "reference-validation"],
    system_context: "Disposable validation fixture",
    step_in_system: "validation",
  });

  create("blueprints", {
    name: "SYNTHETIC Reference Blueprint",
    slug: "synthetic-reference-blueprint",
    description: "Synthetic schema-validation blueprint. It does not represent a real business, customer, revenue result, or operating instruction.",
    system_name: "synthetic-reference-system",
    goal_tags: ["Build Automation Systems"],
    expected_outcome: "Validate schema and reference workflow behavior only",
    setup_time: "5 minutes",
    difficulty_level: "beginner",
  });

  create("updates", {
    title: "SYNTHETIC Reference Update",
    description: "Synthetic fixture validating the public updates workflow.",
    update_type: "Platform Change",
  });

  create("integrations", {
    name: "SYNTHETIC Reference Integration",
    type: "api",
    description: "Synthetic integration metadata only; it cannot connect to any external service and stores no credential.",
    category: "validation",
    setupGuide: "No setup exists for this synthetic fixture.",
    documentation: "Synthetic fixture for disposable validation only.",
  });

  create("ai_feed_posts", {
    title: "SYNTHETIC Reference Feed Post",
    slug: "synthetic-reference-feed-post",
    short_text: "Synthetic feed fixture for validation only.",
    long_form_content: "This fixture contains no real customer, business, financial, or operational claim.",
    category: "Updates",
    tags: ["AI", "Systems"],
    post_type: "update",
    primary_cta_text: "Synthetic reference action",
    primary_cta_link: "#synthetic-reference",
    is_published: true,
    created_by: "synthetic-reference-system",
  });
}, (app) => {
  if ($os.getenv("PB_REFERENCE_SEED_SYNTHETIC") !== "true") return;
  const syntheticKeys = [
    ["tools", "name", "SYNTHETIC Reference Tool"],
    ["blueprints", "slug", "synthetic-reference-blueprint"],
    ["updates", "title", "SYNTHETIC Reference Update"],
    ["integrations", "name", "SYNTHETIC Reference Integration"],
    ["ai_feed_posts", "slug", "synthetic-reference-feed-post"],
  ];
  for (const item of syntheticKeys) {
    try {
      const record = app.findFirstRecordByData(item[0], item[1], item[2]);
      app.delete(record);
    } catch (e) {
      if (!String(e).includes("no rows in result set")) throw e;
    }
  }
});
