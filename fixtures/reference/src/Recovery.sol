// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

// Synthetic research fixture. Not for production or real funds.
contract Recovery {
    address public owner;
    address public immutable device;
    address public immutable backup;
    uint64 public generation;
    mapping(address => bool) public retired;
    mapping(uint64 => mapping(address => uint8)) private approvals;
    error BadApprover();
    error BadGeneration();
    error BadSuccessor();
    error NotOwner();
    error PaymentFailed();

    constructor(address initial, address device_, address backup_) {
        require(initial != address(0) && device_ != address(0) && backup_ != address(0));
        require(initial != device_ && initial != backup_ && device_ != backup_);
        owner = initial;
        device = device_;
        backup = backup_;
    }
    receive() external payable {}

    function approve(address next, uint64 expected) external {
        if (expected != generation) revert BadGeneration();
        if (next == address(0) || next == owner || next == device || next == backup || retired[next]) revert BadSuccessor();
        uint8 bit;
        if (msg.sender == device) bit = 1;
        else if (msg.sender == backup) bit = 2;
        else revert BadApprover();
        uint8 mask = approvals[expected][next] | bit;
        if (mask == 3) {
            retired[owner] = true;
            owner = next;
            generation = expected + 1;
        } else {
            approvals[expected][next] = mask;
        }
    }

    function spend(address payable to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }
}
