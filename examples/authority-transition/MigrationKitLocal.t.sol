// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import "forge-std/Test.sol";
import { MSAAdvanced } from "src/MSAAdvanced.sol";
import { MSAFactory } from "src/MSAFactory.sol";
import { BootstrapConfig } from "src/utils/Bootstrap.sol";
import { IValidator, PackedUserOperation } from "src/interfaces/IERC7579Module.sol";
import { IERC7579Account, Execution } from "src/interfaces/IERC7579Account.sol";
import { ModeLib } from "src/lib/ModeLib.sol";
import { ExecutionLib } from "src/lib/ExecutionLib.sol";
import { IEntryPoint, etchEntrypoint } from "../dependencies/EntryPoint.sol";
import { BootstrapUtil } from "../Bootstrap.t.sol";
import { ECDSA } from "solady/utils/ECDSA.sol";

/// Test-only signer controller. Production accounts and keys are never used.
contract MigrationFixtureValidator is IValidator {
    mapping(address => address) private signer;
    error InvalidFixtureConfiguration();

    function onInstall(bytes calldata data) external {
        address installed = abi.decode(data, (address));
        if (installed == address(0) || signer[msg.sender] != address(0)) {
            revert InvalidFixtureConfiguration();
        }
        signer[msg.sender] = installed;
    }

    function onUninstall(bytes calldata) external {
        delete signer[msg.sender];
    }

    function isModuleType(uint256 id) external pure returns (bool) {
        return id == 1;
    }

    function isInitialized(address account) external view returns (bool) {
        return signer[account] != address(0);
    }

    function validateUserOp(
        PackedUserOperation calldata op,
        bytes32 digest
    )
        external
        view
        returns (uint256)
    {
        return op.sender == msg.sender && matches(msg.sender, digest, op.signature) ? 0 : 1;
    }

    function isValidSignatureWithSender(
        address,
        bytes32 digest,
        bytes calldata signature
    )
        external
        view
        returns (bytes4)
    {
        return matches(msg.sender, digest, signature) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function matches(
        address account,
        bytes32 digest,
        bytes calldata signature
    )
        internal
        view
        returns (bool)
    {
        if (signature.length != 65 || signer[account] == address(0)) return false;
        return ECDSA.tryRecover(digest, signature) == signer[account];
    }
}

contract MigrationKitLocalTest is BootstrapUtil, Test {
    event NormalPayment(
        address beforeAccount,
        address afterAccount,
        uint256 oldBefore,
        uint256 newDelta,
        uint256 deniedDelta,
        uint256 accountDelta,
        bool nonceStable,
        bool oldInstalled
    );
    event Omission(uint256 oldDelta, bool oldInstalled, bool newInstalled);
    IEntryPoint ep;
    MSAAdvanced account;
    MigrationFixtureValidator admin;
    MigrationFixtureValidator oldValidator;
    MigrationFixtureValidator successor;
    uint256 adminKey;
    uint256 oldKey;
    uint256 newKey;
    address receiver;
    bytes32 constDigest = keccak256("LOCAL MIGRATION KIT SYNTHETIC APP CHALLENGE");

    function setUp() public {
        vm.chainId(31_337);
        ep = etchEntrypoint();
        MSAFactory factory = new MSAFactory(address(new MSAAdvanced()));
        admin = new MigrationFixtureValidator();
        oldValidator = new MigrationFixtureValidator();
        successor = new MigrationFixtureValidator();
        address a;
        address b;
        (a, adminKey) = makeAddrAndKey("fixture migration authority");
        (b, oldKey) = makeAddrAndKey("fixture original signer");
        (, newKey) = makeAddrAndKey("fixture successor signer");
        receiver = makeAddr("fixture receiver");
        BootstrapConfig[] memory validators = new BootstrapConfig[](2);
        validators[0] = BootstrapConfig(address(oldValidator), abi.encode(b));
        validators[1] = BootstrapConfig(address(admin), abi.encode(a));
        bytes memory config = bootstrapSingleton._getInitMSACalldata(
            validators,
            new BootstrapConfig[](0),
            _makeBootstrapConfig(address(0), ""),
            makeBootstrapConfig(address(0), "")
        );
        account =
            MSAAdvanced(payable(factory.createAccount(keccak256("migration fixture"), config)));
        vm.deal(address(account), 1000 wei);
        vm.deal(address(this), 1 ether);
        ep.depositTo{ value: 1 ether }(address(account));
        assertTrue(installed(oldValidator));
        assertTrue(installed(admin));
        assertFalse(installed(successor));
    }

    function installed(MigrationFixtureValidator validator) internal view returns (bool) {
        return account.isModuleInstalled(1, address(validator), "");
    }

    function nonce(MigrationFixtureValidator validator) internal view returns (uint256) {
        return ep.getNonce(address(account), uint192(bytes24(bytes20(address(validator)))));
    }

    function sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function operations(
        MigrationFixtureValidator validator,
        uint256 k,
        bytes memory callData
    )
        internal
        view
        returns (PackedUserOperation[] memory ops)
    {
        ops = new PackedUserOperation[](1);
        ops[0] = PackedUserOperation({
            sender: address(account),
            nonce: nonce(validator),
            initCode: "",
            callData: callData,
            accountGasLimits: bytes32(abi.encodePacked(uint128(1e6), uint128(1e6))),
            preVerificationGas: 60_000,
            gasFees: bytes32(abi.encodePacked(uint128(1), uint128(1))),
            paymasterAndData: "",
            signature: ""
        });
        ops[0].signature = sign(k, ep.getUserOpHash(ops[0]));
    }

    function payment() internal view returns (bytes memory) {
        // Use a distinct beneficiary in pay() so EntryPoint fees never masquerade as the transfer.
        return abi.encodeCall(
            IERC7579Account.execute,
            (ModeLib.encodeSimpleSingle(), ExecutionLib.encodeSingle(receiver, 100 wei, ""))
        );
    }

    function beneficiary() internal pure returns (address payable) {
        return payable(address(0xBEE));
    }

    function pay(MigrationFixtureValidator validator, uint256 k) internal {
        ep.handleOps(operations(validator, k, payment()), beneficiary());
    }

    function rotate(bool retire) internal {
        Execution[] memory calls = new Execution[](retire ? 2 : 1);
        calls[0] = Execution(
            address(account),
            0,
            abi.encodeCall(
                IERC7579Account.installModule, (1, address(successor), abi.encode(vm.addr(newKey)))
            )
        );
        if (retire) {
            calls[1] = Execution(
                address(account),
                0,
                abi.encodeCall(
                    IERC7579Account.uninstallModule,
                    (1, address(oldValidator), abi.encode(address(admin), bytes("")))
                )
            );
        }
        ep.handleOps(
            operations(
                admin,
                adminKey,
                abi.encodeCall(
                    IERC7579Account.execute,
                    (ModeLib.encodeSimpleBatch(), ExecutionLib.encodeBatch(calls))
                )
            ),
            beneficiary()
        );
    }

    function assertOldRejection(bytes memory callData) internal {
        PackedUserOperation[] memory ops = operations(oldValidator, oldKey, callData);
        bytes32 actual = keccak256(
            abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error")
        );
        try ep.handleOps(ops, beneficiary()) {
            fail();
        } catch (bytes memory reason) {
            assertEq(keccak256(reason), actual, "expected validation refusal");
        }
    }

    function test_PaymentNormal() public {
        address beforeAccount = address(account);
        bytes32 beforeCode = beforeAccount.codehash;
        uint256 snapshot = vm.snapshotState();
        pay(oldValidator, oldKey);
        assertEq(receiver.balance, 100 wei);
        uint256 oldBefore = receiver.balance;
        assertTrue(vm.revertToStateAndDelete(snapshot));
        rotate(true);
        assertEq(address(account), beforeAccount);
        assertEq(address(account).codehash, beforeCode);
        assertEq(address(account).balance, 1000 wei);
        assertTrue(installed(admin));
        assertTrue(installed(successor));
        assertFalse(installed(oldValidator));
        uint256 newNonce = nonce(successor);
        pay(successor, newKey);
        assertEq(receiver.balance, 100 wei);
        assertEq(nonce(successor), newNonce + 1);
        uint256 oldNonce = nonce(oldValidator);
        uint256 depositBefore = ep.balanceOf(address(account));
        uint256 recipientBeforeDenied = receiver.balance;
        uint256 accountBeforeDenied = address(account).balance;
        assertOldRejection(payment());
        assertEq(receiver.balance, 100 wei);
        assertEq(address(account).balance, 900 wei);
        assertEq(nonce(oldValidator), oldNonce);
        assertEq(ep.balanceOf(address(account)), depositBefore);
        emit NormalPayment(
            beforeAccount,
            address(account),
            oldBefore,
            recipientBeforeDenied,
            receiver.balance - recipientBeforeDenied,
            accountBeforeDenied - address(account).balance,
            nonce(oldValidator) == oldNonce,
            installed(oldValidator)
        );
    }

    function test_PaymentOmitRemovalControl() public {
        rotate(false);
        assertTrue(installed(successor));
        pay(oldValidator, oldKey);
        assertTrue(installed(oldValidator));
        assertEq(receiver.balance, 100 wei);
        assertEq(address(account).balance, 900 wei);
        emit Omission(receiver.balance, installed(oldValidator), installed(successor));
    }

    function test_AppSignaturePolicy() public {
        bytes memory oldSig = abi.encodePacked(address(oldValidator), sign(oldKey, constDigest));
        assertEq(account.isValidSignature(constDigest, oldSig), bytes4(0x1626ba7e));
        rotate(true);
        bytes memory newSig = abi.encodePacked(address(successor), sign(newKey, constDigest));
        assertEq(account.isValidSignature(constDigest, newSig), bytes4(0x1626ba7e));
        (bool ok, bytes memory r) = address(account)
            .staticcall(
                abi.encodeWithSelector(account.isValidSignature.selector, constDigest, oldSig)
            );
        assertFalse(ok);
        assertEq(
            keccak256(r),
            keccak256(abi.encodeWithSignature("InvalidModule(address)", address(oldValidator)))
        );
    }

    function test_OldSignerCannotManageModulesAfterReplacement() public {
        MigrationFixtureValidator spare = new MigrationFixtureValidator();
        bytes memory install = abi.encodeCall(
            IERC7579Account.installModule, (1, address(spare), abi.encode(vm.addr(oldKey)))
        );
        uint256 snapshot = vm.snapshotState();
        ep.handleOps(operations(oldValidator, oldKey, install), beneficiary());
        assertTrue(installed(spare));
        assertTrue(vm.revertToStateAndDelete(snapshot));
        // An unchanged fixture admin authorizes the replacement.
        rotate(true);
        assertOldRejection(install);
        assertFalse(installed(spare));
        assertTrue(installed(admin));
        assertTrue(installed(successor));
    }
}

contract MSASecondTransitionTest is MigrationKitLocalTest {
    function _adminTransition(MigrationFixtureValidator incoming, address signer, MigrationFixtureValidator outgoing, address previous) internal {
        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(address(account),0,abi.encodeCall(IERC7579Account.installModule,(1,address(incoming),abi.encode(signer))));
        calls[1] = Execution(address(account),0,abi.encodeCall(IERC7579Account.uninstallModule,(1,address(outgoing),abi.encode(previous,bytes("")))));
        ep.handleOps(operations(admin,adminKey,abi.encodeCall(IERC7579Account.execute,(ModeLib.encodeSimpleBatch(),ExecutionLib.encodeBatch(calls)))),beneficiary());
        assertTrue(installed(incoming));
        assertFalse(installed(outgoing));
    }

    function _rejectOperation(MigrationFixtureValidator validator,uint256 key,bytes memory data) internal {
        uint256 startNonce = nonce(validator);
        uint256 balance = address(account).balance;
        uint256 deposit = ep.balanceOf(address(account));
        uint256 received = receiver.balance;
        PackedUserOperation[] memory ops = operations(validator,key,data);
        address payable payee = beneficiary();
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector,0,"AA24 signature error"));
        ep.handleOps(ops,payee);
        assertEq(nonce(validator),startNonce);
        assertEq(address(account).balance,balance);
        assertEq(ep.balanceOf(address(account)),deposit);
        assertEq(receiver.balance,received);
    }

    function _assertRemoved(MigrationFixtureValidator validator,uint256 key,bytes memory install) internal {
        _rejectOperation(validator,key,payment());
        bytes memory sig = abi.encodePacked(address(validator),sign(key,constDigest));
        (bool ok,bytes memory data) = address(account).staticcall(abi.encodeCall(account.isValidSignature,(constDigest,sig)));
        assertFalse(ok);
        assertEq(data,abi.encodeWithSignature("InvalidModule(address)",address(validator)));
        _rejectOperation(validator,key,install);
    }

    function test_SecondTransitionAllScopedPaths() public {
        MigrationFixtureValidator latest = new MigrationFixtureValidator();
        MigrationFixtureValidator nextRole = new MigrationFixtureValidator();
        (address finalSigner,uint256 finalKey) = makeAddrAndKey("fixture second successor");
        address original = address(account);
        bytes32 codeHash = original.codehash;
        uint256 balance = original.balance;

        uint256 s = vm.snapshotState();
        pay(oldValidator,oldKey);
        assertEq(receiver.balance,100 wei);
        assertTrue(vm.revertToStateAndDelete(s));
        rotate(true);
        s = vm.snapshotState();
        pay(successor,newKey);
        assertEq(receiver.balance,100 wei);
        assertTrue(vm.revertToStateAndDelete(s));
        _adminTransition(latest,finalSigner,successor,address(latest));
        assertEq(address(account),original);
        assertEq(original.codehash,codeHash);
        assertEq(original.balance,balance);
        assertFalse(installed(oldValidator));
        assertTrue(installed(admin));

        s = vm.snapshotState();
        pay(latest,finalKey);
        assertEq(receiver.balance,100 wei);
        assertTrue(vm.revertToStateAndDelete(s));
        assertEq(account.isValidSignature(constDigest,abi.encodePacked(address(latest),sign(finalKey,constDigest))),bytes4(0x1626ba7e));

        bytes memory install = abi.encodeCall(IERC7579Account.installModule,(1,address(nextRole),abi.encode(makeAddr("next fixture signer"))));
        s = vm.snapshotState();
        ep.handleOps(operations(latest,finalKey,install),beneficiary());
        assertTrue(installed(nextRole));
        assertTrue(vm.revertToStateAndDelete(s));

        _assertRemoved(oldValidator,oldKey,install);
        _assertRemoved(successor,newKey,install);
        assertFalse(installed(nextRole));
    }
}
