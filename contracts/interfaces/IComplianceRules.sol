// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool} from "@fhevm/solidity/lib/FHE.sol";

/// @title IComplianceRules
/// @notice Interface for the compliance aggregation contract
interface IComplianceRules {
    event MinComplianceLevelUpdated(uint8 indexed newLevel);
    event ComplianceChecked(address indexed user);
    event AuthorizedCallerUpdated(address indexed caller, bool indexed allowed);

    error CallerNotAuthorized();
    error AccessProhibited();

    /// @notice Check if user passes compliance (level + blacklist)
    function checkCompliance(address user) external returns (ebool);

    /// @notice Get the current cached result, or the zero handle if no current result exists
    function getComplianceResult(address user) external view returns (ebool);

    /// @notice Whether the cache matches the current attestation ID, revision, and minimum-level policy
    function hasComplianceResult(address user) external view returns (bool);

    function minComplianceLevel() external view returns (uint8);
    function authorizedCallers(address caller) external view returns (bool);
}
