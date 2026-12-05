"use strict";

module.exports = {
  testEnvironment: "jsdom",
  testEnvironmentOptions: {
    url: "http://localhost/soarshelfUpdater-dev/",
  },
  testMatch: ["<rootDir>/tests/**/*.test.js"],
};
