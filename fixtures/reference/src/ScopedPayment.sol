// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @dev Synthetic positive/negative control for a loopback chain only.
contract ScopedPayment {
    address private owner;
    uint256 public payments;

    constructor() {
        owner = msg.sender;
    }

    function rotate(address next) external {
        require(msg.sender == owner);
        owner = next;
    }

    // Fixture only: EIP-1271 authorizes a digest supplied by the relying app.
    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        if (signature.length != 65) return 0xffffffff;
        bytes32 r = bytes32(signature[:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (v != 27 && v != 28) return 0xffffffff;
        if (uint256(s) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0) return 0xffffffff;
        return ecrecover(digest, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function pay(address payable recipient) external payable {
        require(msg.sender == owner && msg.value == 1);
        payments++;
        (bool ok,) = recipient.call{value: 1}("");
        require(ok);
    }
}
