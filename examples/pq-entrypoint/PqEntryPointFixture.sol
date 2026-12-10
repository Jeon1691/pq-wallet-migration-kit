// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FixtureMlDsa65Verifier} from "./PqMigrationFixture.sol";

struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

/// @dev Single-transition, presponsored-with-deposit test fixture only.
contract PqEntryPointFixture {
    error OnlyEntryPoint();
    error InvalidTransition();
    error PaymentFailed();
    address private immutable ENTRY_POINT;
    FixtureMlDsa65Verifier private immutable VERIFIER;
    address public legacySigner;
    bool public isPq;
    bytes private pqKey;

    constructor(address entryPoint, address legacy, FixtureMlDsa65Verifier verifier_) {
        require(legacy != address(0) && entryPoint.code.length != 0);
        ENTRY_POINT = entryPoint;
        legacySigner = legacy;
        VERIFIER = verifier_;
    }

    modifier onlyEntryPoint() {
        if (msg.sender != ENTRY_POINT) revert OnlyEntryPoint();
        _;
    }

    receive() external payable {}

    function authDigest(bytes32 hash, bool app) public view returns (bytes32) {
        return keccak256(abi.encode(app, block.chainid, address(this), isPq, hash));
    }

    function validateUserOp(PackedUserOperation calldata op, bytes32 userOpHash, uint256 missingFunds)
        external view onlyEntryPoint returns (uint256)
    {
        if (missingFunds != 0 || op.sender != address(this)) return 1;
        return _valid(authDigest(userOpHash, false), op.signature) ? 0 : 1;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _valid(authDigest(hash, true), signature) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function executeMigration(bytes calldata key) external onlyEntryPoint {
        if (isPq || key.length != 1952) revert InvalidTransition();
        pqKey = key;
        legacySigner = address(0);
        isPq = true;
    }

    function executePayment(address payable recipient, uint256 amount) external onlyEntryPoint {
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }

    function _valid(bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (isPq) return signature.length == 3309 && VERIFIER.verify(pqKey, digest, signature);
        if (signature.length != 65 || legacySigner == address(0)) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0) return false;
        return ecrecover(digest, v, r, s) == legacySigner;
    }
}
