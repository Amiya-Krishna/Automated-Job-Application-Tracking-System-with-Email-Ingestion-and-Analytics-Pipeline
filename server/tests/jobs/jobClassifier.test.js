const test = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyToken,
  classifyJobInformation,
  normalizeSkillsList,
} = require("../../services/jobClassifier");

test("classifyToken strictly separates skills from documents, benefits, work arrangements, qualifications, and compensation", () => {
  assert.deepEqual(
    ["React.js", "Python", "SQL", "Node.js", "PostgreSQL"].map((t) => ({
      token: t,
      cat: classifyToken(t)?.category,
      val: classifyToken(t)?.normalizedValue,
    })),
    [
      { token: "React.js", cat: "skills", val: "React" },
      { token: "Python", cat: "skills", val: "Python" },
      { token: "SQL", cat: "skills", val: "SQL" },
      { token: "Node.js", cat: "skills", val: "Node.js" },
      { token: "PostgreSQL", cat: "skills", val: "PostgreSQL" },
    ],
  );

  assert.equal(classifyToken("Work from home").category, "workArrangement");
  assert.equal(classifyToken("Work from home").normalizedValue, "Work from home");
  assert.equal(classifyToken("Hybrid").category, "workArrangement");

  assert.equal(classifyToken("Letter of recommendation required").category, "requiredDocuments");
  assert.equal(classifyToken("Resume required").category, "requiredDocuments");
  assert.equal(classifyToken("Portfolio required").category, "requiredDocuments");

  assert.equal(classifyToken("Letter of recommendation provided").category, "benefitsAndPerks");
  assert.equal(classifyToken("Letter of recommendation").category, "benefitsAndPerks");
  assert.equal(classifyToken("Certificate provided").category, "benefitsAndPerks");
  assert.equal(classifyToken("Certification").category, "benefitsAndPerks");
  assert.equal(classifyToken("5 days a week").category, "benefitsAndPerks");
  assert.equal(classifyToken("Free snacks & beverages").category, "benefitsAndPerks");

  assert.equal(classifyToken("B.Tech required").category, "qualificationsAndEligibility");
  assert.equal(classifyToken("Minimum 7.5 CGPA").category, "qualificationsAndEligibility");

  assert.equal(classifyToken("₹20,000/month").category, "compensation");
  assert.equal(classifyToken("Unpaid").category, "compensation");
});

test("classifyJobInformation reclassifies corrupted legacy skill arrays without silently dropping unrecognized info", () => {
  const result = classifyJobInformation({
    title: "Software Engineer Intern",
    company: "Wispr Flow",
    skills: [
      "JavaScript",
      "React.js",
      "Certification",
      "Letter of recommendation",
      "Work from home",
      "5 days a week",
      "Resume required",
      "B.Tech required",
      "₹25,000/month",
      "Mandatory portfolio submission link",
    ],
    description: "",
  });

  assert.deepEqual(result.skills, ["JavaScript", "React"]);
  assert.deepEqual(result.structuredDetails.requiredSkills, ["JavaScript", "React"]);
  assert.equal(result.workArrangement, "Work from home");
  assert.equal(result.compensation, "₹25,000/month");
  assert.ok(result.structuredDetails.benefitsAndPerks.includes("Certificate provided"));
  assert.ok(result.structuredDetails.benefitsAndPerks.includes("Letter of recommendation provided"));
  assert.ok(result.structuredDetails.benefitsAndPerks.includes("5 days a week"));
  assert.ok(result.structuredDetails.requiredDocuments.includes("Resume required"));
  assert.ok(result.structuredDetails.qualificationsAndEligibility.includes("B.Tech required"));
  assert.ok(
    result.structuredDetails.requiredDocuments.includes("Mandatory portfolio submission link") ||
      result.structuredDetails.additionalInformation.includes("Mandatory portfolio submission link"),
  );

  // Confirm normalizeSkillsList never leaks non-skills
  const cleanOnly = normalizeSkillsList(["Certification", "Work from home", "TypeScript", "Docker"]);
  assert.deepEqual(cleanOnly, ["TypeScript", "Docker"]);
});

test("classifyJobInformation parses sectioned JD text into all structured categories and extracts deadline", () => {
  const result = classifyJobInformation({
    title: "Full Stack Developer Intern",
    company: "Acme Corp",
    location: "Remote",
    description: [
      "About the work from home internship",
      "Selected intern's day-to-day responsibilities include:",
      "- Build accessible React UI components and Node.js APIs",
      "- Optimize PostgreSQL database queries",
      "",
      "Skill(s) required",
      "JavaScript, React, Node.js, PostgreSQL, Communication",
      "",
      "Who can apply",
      "- B.Tech in Computer Science or related field",
      "- Available for 6 months",
      "",
      "Documents required",
      "- Resume and GitHub profile",
      "",
      "Perks",
      "- Certificate of completion",
      "- Letter of recommendation provided",
      "- Flexible working hours",
      "",
      "Stipend: ₹15,000 - ₹25,000 /month",
      "Number of openings: 4",
      "Apply by: 20 Dec 2026",
    ].join("\n"),
  });

  assert.equal(result.workArrangement, "Remote");
  assert.equal(result.employmentType, "Internship");
  assert.match(result.compensation, /15,000/);
  assert.equal(result.structuredDetails.jobDetails.openings, "4");
  assert.match(result.applicationDeadline, /^2026-12-20/);
  assert.ok(result.skills.includes("JavaScript"));
  assert.ok(result.skills.includes("React"));
  assert.ok(result.skills.includes("Communication"));
  assert.equal(result.skills.includes("Certificate of completion"), false);
  assert.ok(result.structuredDetails.responsibilities.length >= 2);
  assert.ok(result.structuredDetails.qualificationsAndEligibility.length >= 1);
  assert.ok(result.structuredDetails.requiredDocuments.length >= 1);
  assert.ok(result.structuredDetails.benefitsAndPerks.some((b) => /Certificate/i.test(b)));
});
