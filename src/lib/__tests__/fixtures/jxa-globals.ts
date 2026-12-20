import { strict as assert } from 'node:assert';

function code(value: number) {
  return String.fromCharCode(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
}

/** The JXA boundary shared by the in-memory database and the mock executable. */
export function jxaGlobals(
  evaluate: (script: string, timeoutSeconds: number) => unknown,
  options: { permission?: number; sendError?: number; replyError?: number } = {}
) {
  const target = { aeDesc: {} };
  const nil = { isNil: () => true };
  return {
    Ref: () => [],
    ObjC: {
      import() {},
      unwrap: (value: unknown) => value,
      bindFunction(name: string, signature: unknown) {
        assert.equal(name, 'AEDeterminePermissionToAutomateTarget');
        assert.equal(
          JSON.stringify(signature),
          '["int",["void *","unsigned int","unsigned int","bool"]]'
        );
      },
    },
    $: {
      AEDeterminePermissionToAutomateTarget: () => options.permission ?? 0,
      NSAppleEventSendWaitForReply: 3,
      NSAppleEventSendNeverInteract: 16,
      NSAppleEventDescriptor: {
        descriptorWithBundleIdentifier(id: string) {
          assert.equal(id, 'com.omnigroup.OmniFocus4');
          return target;
        },
        descriptorWithString: (stringValue: string) => ({ stringValue }),
        appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
          eventClass: number,
          eventId: number,
          receiver: unknown,
          returnId: number,
          transactionId: number
        ) {
          assert.equal(code(eventClass) + code(eventId), 'OFOCOFEJ');
          assert.equal(receiver, target);
          assert.equal(returnId, -1);
          assert.equal(transactionId, 0);
          let script: string;
          return {
            setParamDescriptorForKeyword(parameter: { stringValue: string }, key: number) {
              assert.equal(code(key), '----');
              script = parameter.stringValue;
            },
            sendEventWithOptionsTimeoutError(
              flags: number,
              seconds: number,
              error: { code: number }[]
            ) {
              assert.equal(flags, 19);
              assert.ok(seconds > 0);
              if (options.sendError) {
                error[0] = { code: options.sendError };
                return nil;
              }
              const value = options.replyError ? undefined : evaluate(script, seconds);
              return {
                isNil: () => false,
                paramDescriptorForKeyword(key: number) {
                  if (code(key) === 'errn') {
                    return options.replyError
                      ? { isNil: () => false, int32Value: options.replyError }
                      : nil;
                  }
                  assert.equal(code(key), '----');
                  return value === undefined ? nil : { isNil: () => false, stringValue: value };
                },
              };
            },
          };
        },
      },
    },
  };
}
