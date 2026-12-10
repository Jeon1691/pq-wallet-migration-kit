// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;
import "../src/Recovery.sol";

interface Vm {
    function prank(address caller) external;
    function deal(address account, uint256 amount) external;
}

contract RecoveryTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant OLD = address(0x1001);
    address constant FRESH = address(0x1002);
    address constant NEXT = address(0x1003);
    address constant DEVICE = address(0x2001);
    address constant BACKUP = address(0x2002);
    address constant OPERATOR = address(0x2003);
    address constant PAYEE = address(0x3001);
    Recovery a;

    function setUp() public {
        a = new Recovery(OLD, DEVICE, BACKUP);
        vm.deal(address(a), 1000);
    }

    function approve(address caller, address next, uint64 g) internal returns (bool) {
        vm.prank(caller);
        (bool ok,) = address(a).call(abi.encodeCall(a.approve, (next, g)));
        return ok;
    }

    function recover(address next, uint64 g) internal {
        require(approve(DEVICE, next, g), "device approval");
        require(approve(BACKUP, next, g), "backup approval");
    }

    function spend(address caller) internal returns (bool) {
        vm.prank(caller);
        (bool ok,) = address(a).call(abi.encodeCall(a.spend, (payable(PAYEE), 100)));
        return ok;
    }

    function testSameAddressBalanceAndFreshSpendWithoutOperator() public {
        address beforeAddr = address(a);
        recover(FRESH, 0);
        require(address(a) == beforeAddr && a.owner() == FRESH && a.generation() == 1, "continuity");
        require(beforeAddr.balance == 1000, "balance changed during recovery");
        uint256 beforePayee = PAYEE.balance;
        require(spend(FRESH) && beforeAddr.balance == 900 && PAYEE.balance == beforePayee + 100, "fresh spend");
    }

    function testRetiredCannotSpendOrApprove() public {
        recover(FRESH, 0);
        require(!spend(OLD) && !approve(OLD, NEXT, 1), "retired access");
        require(address(a).balance == 1000, "balance changed");
    }

    function testOneFactorInsufficientEvenIfRepeated() public {
        require(approve(DEVICE, FRESH, 0), "first");
        approve(DEVICE, FRESH, 0);
        require(a.owner() == OLD && a.generation() == 0 && !spend(FRESH), "one factor changed owner");
    }

    function testOperatorHasNoAuthority() public {
        require(!approve(OPERATOR, FRESH, 0) && !spend(OPERATOR), "operator privilege");
    }

    function testStaleGenerationDenied() public {
        recover(FRESH, 0);
        require(!approve(DEVICE, NEXT, 0) && !approve(BACKUP, NEXT, 0) && a.owner() == FRESH, "stale accepted");
    }

    function testRetiredCannotBeRestoredByBothRecoveryFactors() public {
        recover(FRESH, 0);
        require(!approve(DEVICE, OLD, 1) && !approve(BACKUP, OLD, 1), "reenrolled");
        require(a.owner() == FRESH && !spend(OLD), "old revived");
    }

    function testTwoDifferentCandidatesDoNotCombine() public {
        require(approve(DEVICE, FRESH, 0) && approve(BACKUP, NEXT, 0), "fixture approvals");
        require(a.owner() == OLD && a.generation() == 0, "mixed candidate");
    }

    function testTwoRecoveriesRetainAllRetirements() public {
        recover(FRESH, 0);
        recover(NEXT, 1);
        require(
            a.owner() == NEXT && a.generation() == 2 && !spend(OLD) && !spend(FRESH) && spend(NEXT),
            "second recovery lost retirement"
        );
    }
}
