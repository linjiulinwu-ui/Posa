import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
await import('../../prototype/character-fit/motion/request-constraints.js');
await import('../../prototype/character-fit/motion/permissions.js');
await import('../../prototype/character-fit/agent-context.js');
await import('../../prototype/character-fit/ai-protocol.js');
globalThis.POSA_POSE_FIELDS = {};
globalThis.POSA_AGENT = { actions: ['none'] };
await import('../../prototype/character-fit/api-contract.js');
await import('../../prototype/character-fit/agent-runtime.js');

test('fixed camera requests cannot write the body while an explicit turn can', () => {
  for (const request of ['再拉近一点。', '镜头往里拉一点，人别动。', '从后面拍一张。']) {
    const route = POSA_AGENT_RUNTIME.route({request});
    assert.equal(route.fixedCameraOnly, true, request);
    assert.equal(route.readOnly, true, request);
  }
  for (const request of ['相机别动，人朝自己的右边转一点。', '人正对镜头一点。', '右手朝镜头转一点。']) {
    const route = POSA_AGENT_RUNTIME.route({request});
    assert.equal(route.fixedCameraOnly, false, request);
    assert.equal(route.readOnly, false, request);
  }
  assert.equal(POSA_AGENT_RUNTIME.route({request:'人别动，抬右手。'}).readOnly, true);
  assert.equal(POSA_AGENT_RUNTIME.route({request:'翻翻下一页。'}).browseOnly, true);
  assert.equal(POSA_AGENT_RUNTIME.tools.some(tool => ['set_camera_view','reset_camera_view'].includes(tool.function.name)), false);
});

test('session can find and resolve a recorded pose after 200 turns without shipping the transcript', () => {
  const session = POSA_AGENT_CONTEXT.session();
  const pose = { motion: { pose: [['head', [0, 0, 0, 1]]] } };
  session.record('咖啡店橱窗边向朋友挥手', '左手放在脸侧。', { snapshot: pose });
  for (let i = 0; i < 199; i++) session.record('自然光摄影第 ' + i + ' 次', '这是一轮测试回复。');
  const matches = session.search('把开头咖啡店橱窗旁，给朋友打招呼的那次找回来。');
  assert.equal(matches[0].id, 'S1');
  assert.equal(matches[0].hasPose, true);
  assert.equal(matches[0].snapshot, undefined);
  assert.deepEqual(session.get('S1'), pose);
  assert.equal(POSA_AGENT_CONTEXT.request({ request: '继续', history: matches }, []).history.length, matches.length < 4 ? matches.length : 4);
  session.clear();
  assert.equal(session.get('S1'), undefined);
});

test('a stop and a discarded message retain their submitted turn numbers and inherit the retained pose', () => {
  const session = POSA_AGENT_CONTEXT.session();
  const active = session.reserve('右手搭膝盖');
  const queued = session.reserve('只改头');
  const stop = session.reserve('停');
  const snapshot = { motion: { pose: [['rightHand', [0, 0, 0, 1]]] } };
  session.complete(queued, '未执行', { status: 'cancelled' });
  session.complete(stop, '已停止', { status: 'cancelled' });
  session.complete(active, '已停下，保留了手部调整', { snapshot, status: 'cancelled' });

  assert.deepEqual(['S1', 'S2', 'S3'].map(id => session.entry(id).request), ['右手搭膝盖', '只改头', '停']);
  assert.equal(session.entry('S2').status, 'cancelled');
  assert.equal(session.get('S3'), snapshot);
  const earlierSessionMatches = POSA_AGENT_CONTEXT.request({
    request: '回到第二轮', sessionMatches: session.search('第2轮'),
  }, []).earlierSessionMatches;
  assert.equal(earlierSessionMatches[0].restorable, true);
  assert.equal(earlierSessionMatches[0].poseFromTurn, 1);
  assert.equal(earlierSessionMatches[0].snapshot, undefined);

  const abandoned = session.reserve('旧会话请求');
  session.clear();
  const fresh = session.reserve('新会话请求');
  assert.equal(session.complete(abandoned, '晚到的回复', { snapshot }), false);
  session.complete(fresh, '收到');
  assert.equal(session.entry('S1').request, '新会话请求');
  assert.equal(session.get('S1'), undefined);
});

test('the next request contains measured contact error, target gap and the two body sides', () => {
  const request = POSA_AGENT_CONTEXT.request({
    request: '再近一点',
    execution: { lastMotion: { status: 'partial', goals: [{
      type: 'contact', status: 'partial', side: 'right', part: 'knee', targetSide: 'left',
      gapCm: 1, surfaceMeasurement: 'outside-tolerance',
      geometry: { distanceCm: 6.2 }, anchor: [0, 1, 2],
    }] } },
  }, []);
  assert.deepEqual(request.previousExecution.goals[0], {
    type: 'contact', status: 'partial', side: 'right', part: 'knee', targetSide: 'left',
    gapCm: 1, surfaceMeasurement: 'outside-tolerance', contactTargetErrorCm: 6.2,
  });
});

test('the restore tool distinguishes unavailable deviation from a measured zero', async () => {
  let version = 1;
  globalThis.POSA_MOTION_APP = {
    capabilities: () => ({}), ready: () => true,
    state: () => ({ version, bodyInstanceId: 'test-rig', pose: {} }), poseEvidence: () => null,
  };
  try {
    for (const deviation of [null, 0]) {
      let requests = 0, toolReceipt;
      const result = await POSA_AGENT_RUNTIME.run({
        request: '恢复第1轮的姿势', history: [], poseCandidates: [], current: {},
      }, {
        provider: 'deepseek', model: 'deepseek-chat',
        complete: async ({ messages }) => {
          if (++requests === 1) return { choices: [{ finish_reason: 'tool_calls', message: {
            tool_calls: [{ id: 'restore-1', type: 'function',
              function: { name: 'restore_session_pose', arguments: '{"id":"S1"}' } }],
          } }] };
          toolReceipt = JSON.parse(messages.find(message => message.tool_call_id === 'restore-1').content);
          const content = JSON.stringify({ intent: 'chat', action: 'none', reply: '已恢复。' });
          return { choices: [{ finish_reason: 'stop', message: { content } }] };
        },
        execute: async name => {
          if (name !== 'restore_session_pose') return {};
          version++;
          return { ok: true, status: 'ok', title: '第一轮', adapted: false, maxDeviationDegrees: deviation };
        },
      });
      const expectedStatus = deviation === null ? 'partial' : 'done';
      assert.equal(toolReceipt.status, expectedStatus);
      assert.equal(toolReceipt.maxDeviationDegrees, deviation);
      assert.equal(result.committedWrite.check.status, expectedStatus);
      if (deviation === null) assert.match(toolReceipt.message, /无法核对/);
    }
  } finally {
    delete globalThis.POSA_MOTION_APP;
  }
});

test('release of one wrist keeps the other wrist and reviews do not create a permanent restriction', () => {
  const tracker=POSA_AGENT_CONTEXT.lockState();
  const two=tracker.update('双手都保持原位。', 'body-a');
  assert.equal(two[0].side,'both');
  const one=tracker.update('左手不用保持了，右手放松一点。', 'body-a');
  assert.deepEqual(one.map(l=>l.side),['right']);
  assert.deepEqual(tracker.update('再来一个不一样的。', 'body-a'),[]);
  tracker.update('接下来脚别动。','body-a');
  assert.equal(tracker.update('换一个拍照姿势。', 'body-a')[0].part,'foot');
  assert.deepEqual(tracker.update('头偏一点。', 'body-b'),[]);
});

test('a later repositioning replaces the earlier pose hold only on that side', () => {
  const tracker = POSA_AGENT_CONTEXT.lockState();
  tracker.update('双手保持。', 'body-a');
  assert.equal(tracker.update('右手翻掌。', 'body-a')[0].side, 'both');
  assert.deepEqual(tracker.update('把右手放下来，手心朝里。', 'body-a').map(lock => lock.side), ['left']);
  assert.equal(tracker.update('右手别动。', 'body-a').length, 2);
  assert.equal(tracker.update('右手抬起来会不会更好？', 'body-a').length, 2);
  tracker.clear();
  tracker.update('接下来双脚固定。', 'body-a');
  assert.equal(tracker.update('右脚往前迈一步。', 'body-a')[0].side, 'both');
  tracker.clear();
  tracker.update('双脚别动。', 'body-a');
  assert.deepEqual(tracker.update('右脚往前迈一步。', 'body-a').map(lock => lock.side), ['left']);
});

test('compact motion receipt retains blocker and reach facts without raw geometry', () => {
  const result=POSA_AGENT_CONTEXT.toolResult('apply_motion',{
    status:'unreachable',ok:false,error:'手臂不可及',
    pose:{glb:'excluded'},
    result:{stateVersion:6,committed:false,goals:[{
      side:'left',part:'knee',type:'contact',reason:'target-outside-reach',distanceH:0.36,
      maxReachH:0.32,shortfallH:0.04,coordinationDegrees:45,
    }]},
  });
  assert.equal(result.goals[0].shortfallH,0.04);
  assert.equal(result.stateVersion,6);
  assert.equal(result.pose,undefined);
});

test('a changed right-hand rotation contradicts a stillness claim, while a preserved position is a distinct fact', () => {
  const before={version:1,height:1,parts:{rightHand:{q:[0,0,0,1],p:[0,0,0]}}};
  const after={version:2,height:1,parts:{rightHand:{q:[1,0,0,0],p:[0,0,0]}}};
  const delta=POSA_AGENT_CONTEXT.changes(before,after);
  assert.deepEqual(POSA_AGENT_CONTEXT.contradictedPreservation('右手没动。',delta),['右手']);
  assert.deepEqual(POSA_AGENT_CONTEXT.contradictedPreservation('右手的原有手部姿态没有动。',delta),['右手']);
  assert.deepEqual(POSA_AGENT_CONTEXT.contradictedPreservation('右手的位置保持不变。',delta),[]);
});

test('multiline model replies keep their line breaks while malformed motion data still fails', () => {
  const completion = content => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  const text = '左手垂在身侧。\n右手微微弯曲。';
  const actual = POSA_API.response('deepseek', completion('{"reply":"' + text + '"}'), [], { agent: true });
  assert.equal(actual.intent, 'chat');
  assert.equal(actual.reply, text);
  assert.throws(() => POSA_API.response('deepseek', completion('{"reply":"' + text + '","controls":[{"control":"bad","degrees":3}]}'), [], { agent: true }), /无效的骨骼控制/);
  assert.throws(() => POSA_API.response('deepseek', completion('{"reply":"' + text + '",}'), [], { agent: true }), { parseFailure: true });
});
