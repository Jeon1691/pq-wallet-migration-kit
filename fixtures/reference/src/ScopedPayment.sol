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

    function pay(address payable recipient) external payable {
        require(msg.sender == owner && msg.value == 1);
        payments++;
        (bool ok,) = recipient.call{value: 1}("");
        require(ok);
    }
}
