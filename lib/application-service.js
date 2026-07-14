const { createApplication, updateApplication, upsertApplicationByUrls } = require("./database");

function createApplicationForUser(db, userId, payload, { upsert = false, preserveId = false } = {}) {
  if (upsert) return upsertApplicationByUrls(db, userId, payload, { preserveId });
  return { application: createApplication(db, userId, payload, { preserveId }), created: true, upserted: false };
}

function updateApplicationForUser(db, userId, id, payload) {
  return updateApplication(db, userId, id, payload);
}

module.exports = { createApplicationForUser, updateApplicationForUser };
