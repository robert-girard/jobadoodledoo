const {
  applicationMatchUrls,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication
} = require("./application-utils");

function findApplicationByUrls(applications, candidate) {
  const candidateUrls = applicationMatchUrls(candidate);
  if (!candidateUrls.size) return -1;
  return applications.findIndex((app) => {
    const existingUrls = applicationMatchUrls(app);
    for (const url of candidateUrls) {
      if (existingUrls.has(url)) return true;
    }
    return false;
  });
}

module.exports = {
  findApplicationByUrls,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication
};
