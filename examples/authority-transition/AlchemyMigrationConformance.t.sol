// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.26;
import {AccountTestBase} from "../utils/AccountTestBase.sol";
import {IModularAccount,ModuleEntity} from "@erc6900/reference-implementation/interfaces/IModularAccount.sol";
import {ModuleEntityLib} from "@erc6900/reference-implementation/libraries/ModuleEntityLib.sol";
import {ValidationConfigLib} from "@erc6900/reference-implementation/libraries/ValidationConfigLib.sol";
import {IEntryPoint} from "@eth-infinitism/account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@eth-infinitism/account-abstraction/interfaces/PackedUserOperation.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {ModularAccountBase} from "../../src/account/ModularAccountBase.sol";

contract MigrationConformanceTest is AccountTestBase {
    using MessageHashUtils for bytes32;
    uint32 constant OLD=201;
    uint32 constant NEW=202;
    uint32 constant APP=203;
    uint32 constant MANAGED=204;
    bytes32 constant CHALLENGE=keccak256("Synthetic migration conformance challenge");
    address oldSigner;
    address newSigner;
    uint256 oldKey;
    uint256 newKey;
    address recipient;
    function setUp() public override {
        (oldSigner,oldKey)=makeAddrAndKey("migration-old");
        (newSigner,newKey)=makeAddrAndKey("migration-new");
        recipient=makeAddr("migration-recipient");
        vm.deal(owner1,1 ether);
        _install(OLD,oldSigner,true);
    }
    function _entity(uint32 id) internal view returns(ModuleEntity) {
        return ModuleEntityLib.pack(address(singleSignerValidationModule),id);
    }
    function _installData(uint32 id,address signer,bool all) internal view returns(bytes memory) {
        return abi.encodeCall(account1.installValidation,(
            ValidationConfigLib.pack(address(singleSignerValidationModule),id,all,true,all),
            new bytes4[](0),abi.encode(id,signer),new bytes[](0)
        ));
    }
    function _install(uint32 id,address signer,bool all) internal {
        _makeRuntime(owner1,_signerValidation,_installData(id,signer,all));
    }
    function _makeRuntime(address actor,ModuleEntity m,bytes memory data) internal {
        vm.prank(actor);
        account1.executeWithRuntimeValidation(data,_encodeSignature(m,GLOBAL_VALIDATION,""));
    }
    function _retire() internal {
        _makeRuntime(owner1,_signerValidation,abi.encodeCall(account1.uninstallValidation,(
            _entity(OLD),abi.encode(OLD),new bytes[](0)
        )));
    }
    function _pack(uint256 key,bytes32 digest) internal pure returns(bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(key,digest);
        return abi.encodePacked(EOA_TYPE_SIGNATURE,r,s,v);
    }
    function _app(uint32 id,uint256 key) internal view returns(bytes memory) {
        return _encode1271Signature(_entity(id),_pack(key,_getModuleReplaySafeHash(address(account1),address(singleSignerValidationModule),CHALLENGE)));
    }
    function _pay(uint32 id,uint256 key) internal returns(bool,bytes memory) {
        PackedUserOperation memory op=PackedUserOperation(address(account1),_encodeNextNonce(address(account1),_entity(id),true),"",
            abi.encodeCall(IModularAccount.execute,(recipient,100,"")),
            _encodeGas(VERIFICATION_GAS_LIMIT,CALL_GAS_LIMIT),0,_encodeGas(1,1),"","");
        op.signature=_encodeSignature(_pack(key,entryPoint.getUserOpHash(op).toEthSignedMessageHash()));
        PackedUserOperation[] memory ops=new PackedUserOperation[](1);
        ops[0]=op;
        return address(entryPoint).call(abi.encodeCall(entryPoint.handleOps,(ops,beneficiary)));
    }
    function _paid(uint32 id,uint256 key) internal {
        uint256 balance=recipient.balance;
        (bool ok,)=_pay(id,key);
        assertTrue(ok,"handleOps failed");
        assertEq(recipient.balance,balance+100);
    }
    function test_userOpPaymentBeforeAndAfter() public {
        _paid(OLD,oldKey);
        address initial=address(account1);
        uint256 prior=initial.balance;
        _install(NEW,newSigner,true);
        _retire();
        assertEq(address(account1),initial);
        assertEq(initial.balance,prior);
        _paid(NEW,newKey);
        uint256 balance=recipient.balance;
        uint256 nonce=_encodeNextNonce(address(account1),_entity(OLD),true);
        (bool ok, bytes memory data)=_pay(OLD,oldKey);
        assertFalse(ok);
        assertEq(data,abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector,0,"AA23 reverted",
            abi.encodeWithSelector(ModularAccountBase.ValidationFunctionMissing.selector,IModularAccount.execute.selector)));
        assertEq(recipient.balance,balance);
        assertEq(_encodeNextNonce(address(account1),_entity(OLD),true),nonce);
    }
    function test_runtimePaymentBeforeAndAfter() public {
        bytes memory action=abi.encodeCall(IModularAccount.execute,(recipient,100,""));
        uint256 initial=recipient.balance;
        _makeRuntime(oldSigner,_entity(OLD),action);
        assertEq(recipient.balance,initial+100);
        _install(NEW,newSigner,true);
        _retire();
        uint256 accountBalance=address(account1).balance;
        vm.expectRevert(abi.encodeWithSelector(ModularAccountBase.ValidationFunctionMissing.selector,IModularAccount.execute.selector));
        _makeRuntime(oldSigner,_entity(OLD),action);
        assertEq(recipient.balance,initial+100);
        assertEq(address(account1).balance,accountBalance);
        _makeRuntime(newSigner,_entity(NEW),action);
        assertEq(recipient.balance,initial+200);
    }
    function test_omissionKeepsOldPayment() public {
        _install(NEW,newSigner,true);
        _paid(OLD,oldKey);
        _paid(NEW,newKey);
        _makeRuntime(oldSigner,_entity(OLD),abi.encodeCall(IModularAccount.execute,(recipient,100,"")));
        assertEq(recipient.balance,300);
        assertEq(account1.isValidSignature(CHALLENGE,_app(OLD,oldKey)),bytes4(0x1626ba7e));
        _makeRuntime(oldSigner,_entity(OLD),_installData(MANAGED,newSigner,false));
        assertEq(singleSignerValidationModule.signers(MANAGED,address(account1)),newSigner);
    }
    function test_appSignatureLifecycle() public {
        bytes memory oldSig=_app(OLD,oldKey);
        assertEq(account1.isValidSignature(CHALLENGE,oldSig),bytes4(0x1626ba7e));
        _install(NEW,newSigner,true);
        _retire();
        assertEq(account1.isValidSignature(CHALLENGE,_app(NEW,newKey)),bytes4(0x1626ba7e));
        vm.expectPartialRevert(ModularAccountBase.SignatureValidationInvalid.selector);
        account1.isValidSignature(CHALLENGE,oldSig);
    }
    function test_managementLifecycle() public {
        bytes memory action=_installData(MANAGED,newSigner,false);
        uint256 snap=vm.snapshotState();
        _makeRuntime(oldSigner,_entity(OLD),action);
        assertEq(singleSignerValidationModule.signers(MANAGED,address(account1)),newSigner);
        assertTrue(vm.revertToState(snap));
        _install(NEW,newSigner,true);
        _retire();
        vm.expectRevert(abi.encodeWithSelector(ModularAccountBase.ValidationFunctionMissing.selector,account1.installValidation.selector));
        _makeRuntime(oldSigner,_entity(OLD),action);
        assertEq(singleSignerValidationModule.signers(MANAGED,address(account1)),address(0));
        _makeRuntime(newSigner,_entity(NEW),action);
        assertEq(singleSignerValidationModule.signers(MANAGED,address(account1)),newSigner);
    }
    function test_separateAppRoleRemainsWhenExplicitlyRetained() public {
        _install(APP,oldSigner,false);
        bytes memory sig=_app(APP,oldKey);
        assertEq(account1.isValidSignature(CHALLENGE,sig),bytes4(0x1626ba7e));
        _install(NEW,newSigner,true);
        _retire();
        assertEq(account1.isValidSignature(CHALLENGE,sig),bytes4(0x1626ba7e));
    }
}

/// Two rotations; all comparisons branch from the same post-rotation checkpoint.
contract AlchemySecondTransitionTest is MigrationConformanceTest {
    uint32 constant FINAL = 205;

    function _remove(uint32 id) internal {
        _makeRuntime(owner1,_signerValidation,abi.encodeCall(account1.uninstallValidation,(
            _entity(id),abi.encode(id),new bytes[](0)
        )));
    }

    function _rejectPayment(uint32 id,uint256 key) internal {
        uint256 balance = recipient.balance;
        uint256 accountBalance = address(account1).balance;
        uint256 nonce = _encodeNextNonce(address(account1),_entity(id),true);
        uint256 deposit = entryPoint.balanceOf(address(account1));
        (bool ok,bytes memory reason) = _pay(id,key);
        assertFalse(ok);
        assertEq(reason,abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector,0,"AA23 reverted",
            abi.encodeWithSelector(ModularAccountBase.ValidationFunctionMissing.selector,IModularAccount.execute.selector)));
        assertEq(recipient.balance,balance);
        assertEq(address(account1).balance,accountBalance);
        assertEq(_encodeNextNonce(address(account1),_entity(id),true),nonce);
        assertEq(entryPoint.balanceOf(address(account1)),deposit);
    }

    function _assertRemoved(uint32 id,address signer,uint256 key,bytes memory recoveryAction) internal {
        _rejectPayment(id,key);
        vm.expectPartialRevert(ModularAccountBase.SignatureValidationInvalid.selector);
        account1.isValidSignature(CHALLENGE,_app(id,key));
        vm.expectRevert(abi.encodeWithSelector(ModularAccountBase.ValidationFunctionMissing.selector,account1.installValidation.selector));
        _makeRuntime(signer,_entity(id),recoveryAction);
        assertEq(singleSignerValidationModule.signers(MANAGED,address(account1)),address(0));
    }

    function _checkSecondTransition(bool keepApp) internal {
        (address finalSigner,uint256 finalKey) = makeAddrAndKey("migration-second-successor");
        address original = address(account1);
        bytes32 codeHash = original.codehash;
        uint256 initialBalance = original.balance;
        if (keepApp) {
            _install(APP,oldSigner,false);
            assertEq(account1.isValidSignature(CHALLENGE,_app(APP,oldKey)),bytes4(0x1626ba7e));
        }
        uint256 snapshot = vm.snapshotState();
        _paid(OLD,oldKey);
        assertTrue(vm.revertToStateAndDelete(snapshot));
        _install(NEW,newSigner,true);
        _remove(OLD);
        snapshot = vm.snapshotState();
        _paid(NEW,newKey);
        assertTrue(vm.revertToStateAndDelete(snapshot));
        _install(FINAL,finalSigner,true);
        _remove(NEW);
        assertEq(address(account1),original);
        assertEq(original.codehash,codeHash);
        assertEq(original.balance,initialBalance);
        assertEq(singleSignerValidationModule.signers(OLD,original),address(0));
        assertEq(singleSignerValidationModule.signers(NEW,original),address(0));
        assertEq(singleSignerValidationModule.signers(FINAL,original),finalSigner);

        snapshot = vm.snapshotState();
        _paid(FINAL,finalKey);
        assertTrue(vm.revertToStateAndDelete(snapshot));
        assertEq(account1.isValidSignature(CHALLENGE,_app(FINAL,finalKey)),bytes4(0x1626ba7e));

        bytes memory recoveryAction = _installData(MANAGED,makeAddr("fixture-next-recovery-role"),false);
        snapshot = vm.snapshotState();
        _makeRuntime(finalSigner,_entity(FINAL),recoveryAction);
        assertEq(singleSignerValidationModule.signers(MANAGED,original),makeAddr("fixture-next-recovery-role"));
        assertTrue(vm.revertToStateAndDelete(snapshot));

        _assertRemoved(OLD,oldSigner,oldKey,recoveryAction);
        _assertRemoved(NEW,newSigner,newKey,recoveryAction);
        if (keepApp) {
            assertEq(account1.isValidSignature(CHALLENGE,_app(APP,oldKey)),bytes4(0x1626ba7e));
        } else {
            vm.expectPartialRevert(ModularAccountBase.SignatureValidationInvalid.selector);
            account1.isValidSignature(CHALLENGE,_app(APP,oldKey));
        }
    }

    function test_SecondTransitionAllScopedPaths() public { _checkSecondTransition(false); }
    function test_SecondTransitionWithRetainedAppRole() public { _checkSecondTransition(true); }
}
