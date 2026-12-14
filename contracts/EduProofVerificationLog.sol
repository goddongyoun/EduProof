// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

contract EduProofVerificationLog {
    address public immutable recorder;
    bytes32 public immutable deploymentId;
    mapping(bytes32 => uint8) public lastStage;

    event VerificationRecorded(
        bytes32 indexed flowId, uint8 indexed stage, bytes32 commitment, uint64 recordedAt
    );

    constructor(bytes32 instanceId) {
        recorder = msg.sender;
        deploymentId = instanceId;
    }

    function record(bytes32 flowId, uint8 stage, bytes32 commitment) external {
        require(msg.sender == recorder, "RECORDER_ONLY");
        require(flowId != bytes32(0) && commitment != bytes32(0), "EMPTY_COMMITMENT");
        require(stage <= 3 && stage == lastStage[flowId] + 1, "WRONG_STAGE");
        lastStage[flowId] = stage;
        emit VerificationRecorded(flowId, stage, commitment, uint64(block.timestamp));
    }
}
