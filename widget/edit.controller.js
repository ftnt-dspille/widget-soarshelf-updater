/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// EDIT controller -- the config editor. The SOAR shell opens it as a $uibModal,
// so the modal close/dismiss contract is wired here: save() closes with the
// config, cancel() dismisses.
(function () {
  angular
    .module("cybersponse")
    .controller("editSoarshelfUpdater105DevCtrl", editSoarshelfUpdater105DevCtrl);

  editSoarshelfUpdater105DevCtrl.$inject = ["$scope", "$uibModalInstance", "config"];

  function editSoarshelfUpdater105DevCtrl($scope, $uibModalInstance, config) {
    // Start from the injected config and close with it: a result built from
    // scratch drops wid and the save silently matches nothing.
    $scope.config = angular.extend(
      { catalogBaseUrl: "https://soarshelf.cse-fortisoar.com", types: ["widget", "connector"], showNotInstalled: false },
      config
    );
    $scope.hasType = function (t) { return $scope.config.types.indexOf(t) !== -1; };
    $scope.toggleType = function (t) {
      var i = $scope.config.types.indexOf(t);
      if (i === -1) $scope.config.types.push(t); else $scope.config.types.splice(i, 1);
    };
    $scope.save = function () {
      if ($uibModalInstance) $uibModalInstance.close($scope.config);
    };
    $scope.cancel = function () {
      if ($uibModalInstance) $uibModalInstance.dismiss("cancel");
    };
  }
})();
