// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {MLDSA} from "mldsa/MLDSA.sol";
import {ML_DSA_65} from "mldsa/IMLDSAVerifier.sol";

/// @dev Local conformance bridge to the pinned, unaudited upstream verifier.
contract FixtureMlDsa65Verifier {
    function verify(bytes calldata key, bytes32 digest, bytes calldata signature) external view returns (bool) {
        return MLDSA.verifyWithContext(
            ML_DSA_65, key, "WalletMigrationKit/PQ-EVM-v1", abi.encodePacked(digest), signature
        );
    }
}

/// @dev Disposable fixture, not a production wallet or an ERC-4337 account.
contract PqMigrationFixture {
    error Unauthorized();
    error PaymentFailed();
    FixtureMlDsa65Verifier private immutable VERIFIER;
    address public legacySigner;
    bytes private pqKey;
    uint256 public nonce;
    bool public isPq;

    constructor(address signer, FixtureMlDsa65Verifier verifier_) {
        require(signer != address(0));
        legacySigner = signer;
        VERIFIER = verifier_;
    }

    receive() external payable {}

    function migrationDigest(bytes calldata key) public view returns (bytes32) {
        return keccak256(abi.encode("MIGRATE", block.chainid, address(this), nonce, keccak256(key)));
    }

    function appDigest(bytes32 challenge) public view returns (bytes32) {
        return keccak256(abi.encode("APP", block.chainid, address(this), isPq, challenge));
    }

    function spendDigest(address recipient, uint256 amount) public view returns (bytes32) {
        return keccak256(abi.encode("PAY", block.chainid, address(this), isPq, nonce, recipient, amount));
    }

    function migrate(bytes calldata key, bytes calldata legacySignature) external {
        if (isPq || key.length != 1952 || !_legacyValid(migrationDigest(key), legacySignature)) revert Unauthorized();
        pqKey = key;
        legacySigner = address(0);
        isPq = true;
    }

    function isValidSignature(bytes32 challenge, bytes calldata signature) external view returns (bytes4) {
        return _valid(appDigest(challenge), signature) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function spend(address payable recipient, uint256 amount, bytes calldata signature) external {
        if (!_valid(spendDigest(recipient, amount), signature)) revert Unauthorized();
        ++nonce;
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }

    function _valid(bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (isPq) return signature.length == 3309 && VERIFIER.verify(pqKey, digest, signature);
        return _legacyValid(digest, signature);
    }

    function _legacyValid(bytes32 digest, bytes calldata signature) private view returns (bool) {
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
