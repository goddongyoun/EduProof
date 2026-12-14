// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Classroom prototype. Only commitments and institutional keys are public.
contract EduProofRegistry {
    address public immutable owner;
    bytes32 public immutable deploymentId;

    struct Issuer { string name; address signer; bool active; }
    struct Record {
        bytes32 issuerId;
        address signer;
        bytes32 digest;
        uint64 registeredAt;
        uint64 revokedAt;
    }

    mapping(bytes32 => Issuer) private issuers;
    mapping(address => bytes32) private signerToIssuer;
    mapping(bytes32 => Record) private records;

    event IssuerAdded(bytes32 indexed issuerId, address indexed signer, string name);
    event IssuerStatusChanged(bytes32 indexed issuerId, bool active);
    event CredentialIssued(bytes32 indexed credentialId, bytes32 indexed issuerId, bytes32 digest);
    event CredentialRevoked(bytes32 indexed credentialId, bytes32 indexed issuerId);

    constructor(bytes32 instanceId) {
        owner = msg.sender;
        deploymentId = instanceId;
    }

    modifier onlyOwner() { require(msg.sender == owner, "OWNER_ONLY"); _; }

    function addIssuer(bytes32 issuerId, string calldata name, address signer) external onlyOwner {
        require(issuerId != bytes32(0) && signer != address(0) && bytes(name).length > 0, "INVALID_ISSUER");
        require(issuers[issuerId].signer == address(0), "ISSUER_EXISTS");
        require(signerToIssuer[signer] == bytes32(0), "KEY_EXISTS");
        issuers[issuerId] = Issuer(name, signer, true);
        signerToIssuer[signer] = issuerId;
        emit IssuerAdded(issuerId, signer, name);
    }

    function setIssuerActive(bytes32 issuerId, bool active) external onlyOwner {
        require(issuers[issuerId].signer != address(0), "UNKNOWN_ISSUER");
        issuers[issuerId].active = active;
        emit IssuerStatusChanged(issuerId, active);
    }

    function issue(bytes32 credentialId, bytes32 digest) external {
        bytes32 issuerId = signerToIssuer[msg.sender];
        require(issuerId != bytes32(0) && issuers[issuerId].active, "ISSUER_NOT_ACTIVE");
        require(credentialId != bytes32(0) && digest != bytes32(0), "INVALID_CREDENTIAL");
        require(records[credentialId].registeredAt == 0, "ALREADY_REGISTERED");
        records[credentialId] = Record(issuerId, msg.sender, digest, uint64(block.timestamp), 0);
        emit CredentialIssued(credentialId, issuerId, digest);
    }

    function revoke(bytes32 credentialId) external {
        Record storage record = records[credentialId];
        require(record.registeredAt != 0, "NOT_REGISTERED");
        // A paused issuer can still withdraw a previously issued certificate.
        require(msg.sender == record.signer, "WRONG_ISSUER");
        require(record.revokedAt == 0, "ALREADY_REVOKED");
        record.revokedAt = uint64(block.timestamp);
        emit CredentialRevoked(credentialId, record.issuerId);
    }

    function getIssuer(bytes32 issuerId) external view returns (Issuer memory) { return issuers[issuerId]; }
    function getRecord(bytes32 credentialId) external view returns (Record memory) { return records[credentialId]; }
}
