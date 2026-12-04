(() => {
  function title(controls = {}, result, saved = []) {
    const goals = (result?.goals || []).filter(goal => goal.status === 'success');
    const contact = goals.find(goal => goal.type === 'contact' && ['waist', 'jaw', 'chin', 'knee'].includes(goal.part));
    const contactNames = { waist:'扶腰', jaw:'托腮', chin:'托下巴', knee:'扶膝' };
    const side = contact?.side === 'left' ? '左手' : contact?.side === 'right' ? '右手' : '';
    const seated = goals.some(goal => ['sit','cross_legged'].includes(goal.type)) ||
      (controls.leftKnee > 60 && controls.rightKnee > 60 && controls.leftHip > 40 && controls.rightHip > 40);
    const left = controls.leftArmRaise > 42 || controls.leftArmForward > 45;
    const right = controls.rightArmRaise > 42 || controls.rightArmForward > 45;
    const head = Math.abs(controls.headTilt || 0) > 8 ? '歪头' : Math.abs(controls.headYaw || 0) > 18 ? '侧首' : '';
    const leg = side => Math.abs(controls[side + 'Hip'] || 0) > 25 ||
      Math.abs(controls[side + 'Knee'] || 0) > 35 || Math.abs(controls[side + 'HipAbduct'] || 0) > 20;
    const stance = seated ? '坐姿' : leg('left') && leg('right') ? '双腿屈伸' :
      leg('left') ? '左腿屈伸' : leg('right') ? '右腿屈伸' :
      Math.abs(controls.bodyYaw || 0) > 22 ? '转身' : Math.abs(controls.bodyForwardLean || 0) > 12 ? '前倾' : '';
    const base = [stance, contact ? side + contactNames[contact.part] :
      left && right ? '双手抬起' : left ? '抬左手' : right ? '抬右手' : '', head].filter(Boolean).join(' · ') || '自然站姿';
    const taken = new Set(saved.map(entry => entry.title));
    let name = base;
    for (let number = 2; taken.has(name); number++) name = `${base} ${number}`;
    return name;
  }
  window.POSA_POSE_TITLE = { title };
})();
