// Individually composed full-body photography studies. No body × hands product.
// Reference photographs remain with their authors; only our avatar renders ship.
import { photographyStudiesExt } from './photography-presets-ext.mjs';

export const photographyReferences = {
  street:'https://www.sohu.com/a/480322208_131816',
  portrait:'https://visualeducation.com/female-poses-for-portrait-photography/',
  travel:'https://www.flytographer.com/blog/poses-for-women/',
  floor:'https://cardina.vn/blogs/chup-hinh/cach-tao-dang-chup-anh-ngoi',
  editorial:'https://k.sina.com.cn/article_2674817101_p9f6e784d027019zgg.html',
  korean:'https://www.girlstalk.cc/article/75409',
};
const groups = {
  stand:['松弛站拍','stand',['street','travel']],
  walk:['行走抓拍','stand',['travel','street']],
  floor:['草地坐拍','sit',['floor','portrait']],
  crouch:['低位蹲拍','crouch',['street','editorial']],
  kneel:['跪姿写真','kneel',['editorial','street']],
  recline:['侧卧与舒展','lie',['korean','portrait']],
  // —— 网感常用姿势的补充分类（供 UI 分类栏使用）——
  street:['街拍松弛','stand',['street','travel']],
  moody:['氛围感','stand',['editorial','portrait']],
  portrait:['肖像氛围','stand',['portrait','editorial']],
  seated:['坐姿倚靠','sit',['portrait','street']],
  low:['低位地面','crouch',['street','editorial']],
  sport:['运动活力','stand',['sport','street']],
  dance:['舞蹈定格','stand',['dance','editorial']],
};
// UI 分类栏用的大类（把细分 group 归到 10 类，避免分类过碎）
export const photographyUiCategories = {
  stand:['松弛街拍','stand',['street','travel']],
  street:['松弛街拍','stand',['street','travel']],
  walk:['行走抓拍','stand',['travel','street']],
  moody:['氛围感','stand',['editorial','portrait']],
  portrait:['肖像氛围','stand',['portrait','editorial']],
  seated:['坐姿倚靠','sit',['portrait','street']],
  floor:['坐姿倚靠','sit',['floor','portrait']],
  crouch:['低位蹲拍','crouch',['street','editorial']],
  low:['低位蹲拍','crouch',['street','editorial']],
  kneel:['跪姿写真','kneel',['editorial','street']],
  recline:['侧卧舒展','lie',['korean','portrait']],
  sport:['运动活力','stand',['sport','street']],
  dance:['舞蹈定格','stand',['dance','editorial']],
};
// Each row describes a distinct composition, with its own lower-body shape,
// torso direction and negative space. Similar names are not counted as diversity.
const coreStudies = [
  ['stand','交错站 · 低头看脚尖',{bodyYaw:18,headNod:20,leftHip:12,leftHipAbduct:-8,rightHipAbduct:5,rightKnee:16,leftArmForward:8,rightElbow:25}],
  ['stand','侧身回眸',{bodyYaw:105,neckYaw:-30,headYaw:-32,leftKnee:23,rightHip:8,leftArmForward:-12,rightArmForward:25,rightElbow:55}],
  ['stand','踮脚伸懒腰',{bodyYaw:-15,leftArmRaise:104,rightArmRaise:115,leftElbow:28,rightElbow:50,upperChestPitch:-7,headNod:-12,leftAnklePitch:-18,rightAnklePitch:-18,rightKnee:12}],
  ['stand','侧踢小腿 · 俏皮招呼',{bodyYaw:8,rightKnee:110,rightHip:-12,rightHipAbduct:20,leftArmRaise:-30,rightArmRaise:38,rightElbow:85,headTilt:12}],
  ['stand','背影 · 一臂举向天空',{bodyYaw:168,leftArmRaise:110,leftElbow:15,rightArmRaise:-32,rightKnee:25,neckYaw:-20,headYaw:-22}],
  ['stand','侧倾 · 双臂展开',{bodyYaw:-30,bodyLean:14,pelvisRoll:-5,leftArmRaise:0,rightArmRaise:24,leftElbow:10,rightElbow:20,leftHipAbduct:12,rightKnee:28,headTilt:-12}],
  ['stand','迎风 · 一手遮阳',{bodyYaw:28,headNod:-9,rightArmRaise:45,rightElbow:128,rightArmForward:12,leftArmRaise:-28,leftHip:15,rightHip:-7,leftKnee:18}],
  ['stand','侧面 · 双臂后舒展',{bodyYaw:78,leftArmForward:-32,rightArmForward:-28,leftArmRaise:-25,rightArmRaise:-25,leftElbow:8,rightElbow:18,upperChestPitch:-8,headNod:-15,rightKnee:20}],
  ['stand','前倾探身 · 看向镜头',{bodyYaw:-10,bodyForwardLean:22,headNod:-13,leftHip:16,rightHip:18,leftKnee:18,rightKnee:20,leftArmForward:12,rightArmForward:14,leftElbow:55,rightElbow:60}],
  ['stand','高低手 · S 形侧线',{bodyYaw:35,bodyLean:-10,pelvisRoll:7,leftArmRaise:92,leftElbow:55,rightArmRaise:-15,rightElbow:95,leftHipAbduct:9,rightHip:18,rightKnee:35,headTilt:9}],
  ['stand','侧抬腿 · 双手展开',{bodyYaw:-12,leftHipAbduct:38,leftKnee:18,rightKnee:8,leftArmRaise:14,rightArmRaise:25,rightElbow:18,headTilt:-7}],
  ['stand','背身 · 屈膝回头',{bodyYaw:145,rightKnee:85,rightHip:-8,leftArmRaise:-15,leftElbow:72,rightArmRaise:-36,neckYaw:-30,headYaw:-35,headTilt:5}],
  ['stand','收肩低首 · 双手前收',{bodyYaw:-28,leftArmForward:35,rightArmForward:40,leftElbow:95,rightElbow:110,leftShoulderLift:6,rightShoulderLift:6,headNod:17,leftHipAbduct:-7,rightKnee:32}],
  ['stand','单手高举 · 斜线延伸',{bodyYaw:20,rightArmRaise:120,rightElbow:10,leftArmRaise:-15,leftElbow:45,bodyLean:9,leftHipAbduct:18,rightHip:10,headTilt:-10}],
  ['stand','四分之三侧身 · 前脚点地',{bodyYaw:55,leftHip:28,leftKnee:8,leftAnklePitch:-20,rightHip:-5,leftArmRaise:-20,leftElbow:70,rightArmForward:-15,headYaw:-25}],
  ['stand','双手耳畔 · 轻轻歪头',{bodyYaw:-15,leftArmRaise:30,rightArmRaise:38,leftElbow:135,rightElbow:140,leftArmForward:12,rightArmForward:15,headTilt:14,leftKnee:12,rightHipAbduct:10}],
  ['stand','开阔站姿 · 抬头迎光',{bodyYaw:-40,leftHipAbduct:20,rightHipAbduct:16,leftArmRaise:35,rightArmRaise:44,leftElbow:45,rightElbow:65,headNod:-18,upperChestPitch:-6}],
  ['stand','回身抬臂 · 转裙瞬间',{bodyYaw:68,leftHip:22,rightHip:-9,leftKnee:32,rightKnee:14,leftArmRaise:48,rightArmRaise:8,leftElbow:72,rightElbow:24,headYaw:-25}],
  ['stand','单腿折起 · 低位摊手',{bodyYaw:-32,leftKnee:120,leftHip:12,leftHipAbduct:14,rightArmForward:25,leftArmForward:32,leftArmRaise:-20,rightArmRaise:-22,leftElbow:58,rightElbow:62}],
  ['stand','正面微侧 · 一臂画弧',{bodyYaw:12,leftArmRaise:75,leftElbow:112,rightArmRaise:-34,rightElbow:20,leftHipAbduct:-10,rightHipAbduct:5,leftHip:8,rightKnee:14,headTilt:-8}],
  ['walk','向前迈步 · 手臂自然摆',{bodyYaw:22,leftHip:32,rightHip:-12,leftKnee:22,rightKnee:12,leftArmForward:-20,rightArmForward:32,rightElbow:28,headYaw:-10}],
  ['walk','大步侧行 · 看向远处',{bodyYaw:75,leftHip:-15,rightHip:45,leftKnee:20,rightKnee:16,leftArmForward:30,rightArmForward:-24,leftElbow:35,headYaw:-12}],
  ['walk','小跑回头',{bodyYaw:125,leftHip:40,rightHip:-12,leftKnee:35,rightKnee:110,leftArmForward:-20,rightArmForward:45,leftElbow:90,rightElbow:85,neckYaw:-25,headYaw:-30}],
  ['walk','轻快踢腿 · 一手挥起',{bodyYaw:-32,leftHip:48,leftKnee:20,rightHip:-5,rightKnee:12,rightArmRaise:56,rightElbow:60,leftArmForward:-22,headTilt:7}],
  ['walk','走过镜头 · 低头微笑',{bodyYaw:-70,leftHip:36,rightHip:-14,leftKnee:12,rightKnee:25,leftArmForward:-16,rightArmForward:28,leftElbow:32,headNod:16,headYaw:15}],
  ['walk','转身招手 · 后脚勾起',{bodyYaw:-110,leftKnee:95,leftHip:-8,rightHip:18,rightKnee:18,leftArmRaise:35,leftElbow:100,rightArmForward:-15,neckYaw:24,headYaw:32}],
  ['walk','跨步展开 · 旅行合影',{bodyYaw:5,leftHip:30,rightHip:-18,leftHipAbduct:16,rightHipAbduct:12,leftKnee:12,rightKnee:20,leftArmRaise:15,rightArmRaise:32,headTilt:6}],
  ['walk','半步停顿 · 单臂举高',{bodyYaw:48,leftHip:-9,rightHip:34,rightKnee:40,leftKnee:8,leftArmRaise:115,leftElbow:22,rightArmForward:8,rightElbow:55,headYaw:-28}],
  ['walk','轻盈跃步定格',{bodyYaw:-20,leftHip:30,leftKnee:95,rightHip:-16,rightKnee:28,leftArmRaise:50,rightArmRaise:85,leftElbow:65,rightElbow:34,headNod:-8}],
  ['walk','背身走远 · 张开双臂',{bodyYaw:170,leftHip:28,rightHip:-12,leftKnee:28,rightKnee:12,leftArmRaise:2,rightArmRaise:16,leftElbow:20,rightElbow:36,headYaw:15}],
  ['walk','侧步回望 · 掠过发梢',{bodyYaw:95,leftHip:15,rightHip:10,leftHipAbduct:22,rightKnee:26,leftArmRaise:30,leftElbow:130,rightArmForward:-18,neckYaw:-22,headYaw:-32}],
  ['walk','俯身奔向镜头',{bodyYaw:-12,bodyForwardLean:16,leftHip:55,leftKnee:65,rightHip:-15,rightKnee:70,leftArmForward:-28,rightArmForward:42,leftElbow:88,rightElbow:95,headNod:-10}],
  ['floor','草地坐 · 双腿向前',{bodyPitch:-18,leftHip:92,rightHip:92,leftKnee:16,rightKnee:25,bodyYaw:-12,leftArmForward:-25,rightArmForward:-24,leftElbow:8,rightElbow:10,headTilt:6,bodyForwardLean:12}],
  ['floor','斜坐 · 一腿伸长一腿收',{bodyPitch:-18,bodyYaw:35,leftHip:92,leftKnee:8,rightHip:110,rightKnee:110,rightHipAbduct:28,leftArmForward:-22,rightArmForward:30,rightElbow:105,headYaw:-22,bodyForwardLean:12}],
  ['floor','抱膝轮廓 · 低头',{bodyPitch:-35,bodyYaw:-25,leftHip:118,rightHip:112,leftKnee:130,rightKnee:126,leftArmForward:55,rightArmForward:48,leftElbow:92,rightElbow:108,bodyForwardLean:12,headNod:18}],
  ['floor','并膝坐 · 单手高举',{bodyPitch:-35,bodyYaw:8,leftHip:108,rightHip:108,leftKnee:90,rightKnee:90,leftArmRaise:112,leftElbow:15,rightArmForward:35,rightElbow:80,headTilt:-8,bodyForwardLean:12}],
  ['floor','后撑坐 · 迎光仰首',{bodyPitch:-18,bodyYaw:58,leftHip:98,rightHip:95,leftKnee:42,rightKnee:52,leftArmForward:-40,rightArmForward:-35,leftArmRaise:-20,rightArmRaise:-25,headNod:-16,upperChestPitch:-8,bodyForwardLean:12}],
  ['floor','坐地侧看 · 双臂舒展',{bodyPitch:-18,bodyYaw:-35,leftHip:95,rightHip:100,leftKnee:50,rightKnee:65,leftHipAbduct:8,rightHipAbduct:8,leftArmRaise:12,rightArmRaise:25,headYaw:22,bodyForwardLean:12}],
  ['floor','一腿收起 · 遮阳',{bodyPitch:-18,bodyYaw:20,leftHip:95,leftKnee:12,rightHip:115,rightKnee:130,rightHipAbduct:35,rightArmRaise:40,rightElbow:130,leftArmForward:-20,headNod:-8,bodyForwardLean:12}],
  ['floor','宽腿坐 · 身体向前',{bodyPitch:-18,bodyYaw:-8,leftHip:95,rightHip:95,leftHipAbduct:45,rightHipAbduct:42,leftKnee:15,rightKnee:25,bodyForwardLean:20,leftArmForward:40,rightArmForward:45,leftElbow:25,rightElbow:30,headNod:-8}],
  ['floor','侧面坐 · 手臂上伸',{bodyPitch:-35,bodyYaw:90,leftHip:105,rightHip:108,leftKnee:95,rightKnee:110,leftArmRaise:112,rightArmRaise:92,leftElbow:20,rightElbow:65,headYaw:-18,bodyForwardLean:12}],
  ['floor','双膝错落 · 单臂后撑',{bodyPitch:-18,bodyYaw:-48,leftHip:118,leftKnee:135,rightHip:95,rightKnee:45,leftArmForward:-35,rightArmForward:38,rightElbow:92,headTilt:9,bodyForwardLean:12}],
  ['floor','放松伸腿 · 回头看',{bodyPitch:-18,bodyYaw:125,leftHip:90,rightHip:98,leftKnee:10,rightKnee:60,leftArmForward:-28,rightArmForward:-22,neckYaw:-25,headYaw:-30,bodyForwardLean:12}],
  ['floor','内收小腿 · 手在脸侧',{bodyPitch:-35,bodyYaw:12,leftHip:112,rightHip:105,leftKnee:130,rightKnee:120,leftHipAbduct:26,rightHipAbduct:22,leftHipTwist:20,rightHipTwist:18,rightArmRaise:20,rightElbow:138,rightArmForward:20,headTilt:10,bodyForwardLean:12}],
  ['floor','展开双腿 · 一手向天空',{bodyPitch:-18,bodyYaw:30,leftHip:95,rightHip:98,leftHipAbduct:32,rightHipAbduct:28,leftKnee:8,rightKnee:75,leftArmRaise:118,leftElbow:12,rightArmForward:-32,headNod:-12,bodyForwardLean:12}],
  ['floor','坐地蜷腿 · 双手前伸',{bodyPitch:-35,bodyYaw:-65,leftHip:115,rightHip:115,leftKnee:125,rightKnee:120,leftArmForward:65,rightArmForward:60,leftElbow:25,rightElbow:35,bodyForwardLean:15,headYaw:25}],
  ['floor','长腿斜线 · 两手抬起',{bodyPitch:-18,bodyYaw:48,leftHip:92,rightHip:104,leftKnee:5,rightKnee:45,leftArmRaise:38,rightArmRaise:62,leftElbow:95,rightElbow:70,headTilt:-7,bodyForwardLean:12}],
  ['floor','侧收腿 · 看向膝间',{bodyPitch:-35,bodyYaw:-18,leftHip:102,rightHip:112,leftKnee:125,rightKnee:138,leftHipAbduct:35,rightHipAbduct:18,leftHipTwist:30,rightHipTwist:-15,bodyLean:8,headNod:20,leftArmForward:45,rightArmForward:35,bodyForwardLean:12}],
  ['floor','靠后伸腿 · 手臂画弧',{bodyYaw:72,bodyPitch:-10,leftHip:100,rightHip:105,leftKnee:12,rightKnee:65,leftArmRaise:100,leftElbow:65,rightArmForward:-40,rightElbow:8,headNod:-10,bodyForwardLean:12}],
  ['floor','单膝高起 · 另一腿展开',{bodyPitch:-18,bodyYaw:18,leftHip:120,leftKnee:140,rightHip:90,rightKnee:12,rightHipAbduct:28,leftArmForward:35,leftElbow:100,rightArmRaise:-12,rightElbow:60,headYaw:-12,bodyForwardLean:12}],
  ['floor','背影坐地 · 侧首',{bodyPitch:-18,bodyYaw:165,leftHip:98,rightHip:108,leftKnee:60,rightKnee:95,leftArmForward:-30,rightArmForward:-22,neckYaw:-28,headYaw:-30,bodyForwardLean:12}],
  ['floor','开阔坐姿 · 双手上伸',{bodyPitch:-18,bodyYaw:-28,leftHip:95,rightHip:98,leftHipAbduct:35,rightHipAbduct:30,leftKnee:65,rightKnee:70,leftArmRaise:118,rightArmRaise:105,leftElbow:12,rightElbow:30,headNod:-8,bodyForwardLean:12}],
  ['crouch','侧蹲 · 低头看地面',{bodyYaw:72,leftHip:112,rightHip:108,leftKnee:140,rightKnee:138,bodyForwardLean:18,leftArmForward:30,rightArmForward:22,leftElbow:65,rightElbow:80,headNod:14}],
  ['crouch','并膝蹲 · 手在脸旁',{bodyYaw:10,leftHip:115,rightHip:115,leftKnee:140,rightKnee:140,rightArmRaise:20,rightElbow:140,rightArmForward:20,leftArmForward:35,leftElbow:80,headTilt:12}],
  ['crouch','一腿展开 · 低位侧线',{bodyYaw:35,leftHip:108,leftKnee:140,rightHip:55,rightKnee:15,rightHipAbduct:42,leftArmForward:30,leftElbow:95,rightArmRaise:-10,rightElbow:30,bodyLean:-8}],
  ['crouch','宽膝蹲 · 看向镜头',{bodyYaw:-15,leftHip:112,rightHip:110,leftKnee:140,rightKnee:135,leftHipAbduct:28,rightHipAbduct:30,leftArmForward:40,rightArmForward:40,leftElbow:70,rightElbow:75,headNod:-7}],
  ['crouch','背身蹲 · 回头',{bodyYaw:150,leftHip:108,rightHip:115,leftKnee:140,rightKnee:138,leftArmForward:20,rightArmForward:35,neckYaw:-25,headYaw:-35}],
  ['crouch','低位展开 · 单手高举',{bodyYaw:-35,leftHip:110,rightHip:118,leftKnee:135,rightKnee:140,leftHipAbduct:15,rightHipAbduct:25,leftArmRaise:118,leftElbow:8,rightArmForward:20,rightElbow:85,headNod:-12}],
  ['crouch','斜蹲 · 一臂向镜头',{bodyYaw:42,leftHip:120,rightHip:102,leftKnee:140,rightKnee:128,leftArmForward:75,leftElbow:10,rightArmForward:30,rightElbow:90,headYaw:-25}],
  ['crouch','抱膝小团子',{bodyYaw:-28,leftHip:120,rightHip:120,leftKnee:140,rightKnee:140,bodyForwardLean:26,leftArmForward:55,rightArmForward:50,leftElbow:100,rightElbow:110,headNod:18}],
  ['crouch','一高一低 · 错膝蹲',{bodyYaw:-55,leftHip:120,leftKnee:140,rightHip:65,rightKnee:90,rightHipAbduct:20,rightArmRaise:28,rightElbow:130,leftArmForward:30,leftElbow:70,headYaw:25}],
  ['crouch','舒展侧蹲 · 双臂横开',{bodyYaw:12,leftHip:110,leftKnee:140,rightHip:58,rightKnee:30,rightHipAbduct:40,leftArmRaise:8,rightArmRaise:25,leftElbow:18,rightElbow:30,headTilt:7}],
  ['crouch','低头侧蹲 · 一手遮额',{bodyYaw:85,leftHip:115,rightHip:110,leftKnee:138,rightKnee:140,leftArmRaise:35,leftElbow:132,rightArmForward:35,rightElbow:65,headNod:8}],
  ['crouch','重心偏侧 · 抬头迎光',{bodyYaw:-20,leftHip:105,rightHip:118,leftKnee:125,rightKnee:140,leftHipAbduct:35,bodyLean:-10,rightArmRaise:55,rightElbow:75,leftArmForward:25,headNod:-18}],
  ['crouch','俯身半蹲 · 手臂后展',{bodyYaw:55,leftHip:80,rightHip:85,leftKnee:100,rightKnee:105,bodyForwardLean:28,leftArmForward:-30,rightArmForward:-25,headNod:-16}],
  ['crouch','单腿前伸 · 侧首坐低',{bodyYaw:-45,leftHip:95,leftKnee:12,rightHip:115,rightKnee:140,leftHipAbduct:12,rightArmForward:-20,leftArmRaise:50,leftElbow:90,headYaw:25}],
  ['kneel','双膝跪 · 躯干直立',{bodyYaw:22,leftHip:5,rightHip:5,leftKnee:100,rightKnee:100,leftHipAbduct:7,rightHipAbduct:7,leftArmForward:18,rightArmForward:20,leftElbow:40,rightElbow:45,headTilt:5}],
  ['kneel','侧跪 · 一臂高举',{bodyYaw:78,leftHip:10,rightHip:5,leftKnee:100,rightKnee:98,leftArmRaise:115,leftElbow:18,rightArmForward:20,rightElbow:55,headYaw:-25}],
  ['kneel','单膝跪 · 前腿支起',{bodyYaw:32,leftHip:100,leftKnee:95,rightHip:-10,rightKnee:125,leftArmForward:35,leftElbow:65,rightArmRaise:-30,headYaw:-18}],
  ['kneel','跪坐 · 低头轻收肩',{bodyYaw:-25,leftHip:55,rightHip:55,leftKnee:140,rightKnee:140,bodyForwardLean:8,leftArmForward:30,rightArmForward:35,leftElbow:65,rightElbow:75,headNod:18}],
  ['kneel','宽膝直跪 · 双手上举',{bodyYaw:-12,leftHip:8,rightHip:10,leftKnee:100,rightKnee:100,leftHipAbduct:25,rightHipAbduct:25,leftArmRaise:105,rightArmRaise:120,leftElbow:45,rightElbow:15,headNod:-10}],
  ['kneel','单膝跪 · 回头看',{bodyYaw:125,leftHip:95,leftKnee:100,rightHip:0,rightKnee:135,leftArmForward:28,rightArmForward:-20,neckYaw:-24,headYaw:-32}],
  ['kneel','跪坐侧倾 · 手臂展开',{bodyYaw:42,leftHip:43,rightHip:50,leftKnee:140,rightKnee:140,leftHipAbduct:15,rightHipAbduct:18,bodyLean:15,leftArmRaise:8,rightArmRaise:32,headTilt:-12}],
  ['kneel','前俯双跪 · 看向前方',{bodyYaw:58,leftHip:55,rightHip:55,leftKnee:140,rightKnee:140,bodyForwardLean:30,leftArmForward:65,rightArmForward:62,leftElbow:12,rightElbow:18,headNod:-16}],
  ['kneel','单膝跪 · 一手遮阳',{bodyYaw:-35,leftHip:0,leftKnee:135,rightHip:105,rightKnee:90,leftArmRaise:40,leftElbow:130,rightArmForward:30,rightElbow:70,headNod:-8}],
  ['kneel','背身跪坐 · 单臂伸展',{bodyYaw:160,leftHip:50,rightHip:45,leftKnee:140,rightKnee:140,leftArmRaise:110,leftElbow:20,rightArmForward:18,neckYaw:-20,headYaw:-25}],
  ['kneel','高跪侧弯 · 弧形轮廓',{bodyYaw:20,leftHip:12,rightHip:10,leftKnee:100,rightKnee:100,bodyLean:15,leftArmRaise:115,leftElbow:55,rightArmRaise:-25,rightElbow:30,headTilt:-12}],
  ['kneel','单膝低位 · 双臂前伸',{bodyYaw:72,leftHip:115,leftKnee:120,rightHip:15,rightKnee:140,bodyForwardLean:15,leftArmForward:85,rightArmForward:80,leftElbow:15,rightElbow:28,headYaw:-20}],
  ['kneel','并膝跪坐 · 双手耳旁',{bodyYaw:-8,leftHip:50,rightHip:50,leftKnee:140,rightKnee:140,leftArmRaise:25,rightArmRaise:35,leftElbow:138,rightElbow:140,leftArmForward:18,rightArmForward:16,headTilt:12}],
  ['kneel','宽膝跪坐 · 看向侧面',{bodyYaw:-48,leftHip:45,rightHip:50,leftKnee:140,rightKnee:138,leftHipAbduct:35,rightHipAbduct:30,leftArmForward:25,rightArmForward:-22,leftElbow:70,headYaw:30}],
  ['recline','侧卧 · 长腿错落',{bodyRoll:82,bodyYaw:20,leftHip:8,leftKnee:20,rightHip:28,rightKnee:60,leftArmRaise:65,leftElbow:110,rightArmForward:30,rightElbow:85,headTilt:-10}],
  ['recline','侧卧 · 一膝轻起',{bodyRoll:-75,bodyYaw:15,leftHip:10,leftKnee:8,rightHip:65,rightKnee:105,leftArmRaise:85,leftElbow:55,rightArmRaise:95,rightElbow:35,headYaw:15}],
  ['recline','侧卧蜷腿 · 单臂弯起',{bodyRoll:-82,bodyYaw:-35,leftHip:65,rightHip:72,leftKnee:110,rightKnee:120,leftArmRaise:60,leftElbow:125,rightArmRaise:15,rightElbow:75,headTilt:8}],
  ['recline','侧倚 · 一腿收一腿展',{bodyRoll:-48,bodyYaw:-35,leftHip:55,leftKnee:10,rightHip:100,rightKnee:115,leftArmForward:-25,rightArmForward:-20,leftElbow:10,rightElbow:15,headNod:20}],
  ['recline','侧卧蜷腿 · 柔和弧线',{bodyRoll:-85,bodyYaw:-15,leftHip:70,rightHip:80,leftKnee:105,rightKnee:120,leftArmForward:40,rightArmForward:55,leftElbow:95,rightElbow:110,headTilt:8}],
  ['recline','侧躺舒展 · 一臂过顶',{bodyRoll:78,bodyYaw:-30,leftHip:5,leftKnee:12,rightHip:35,rightKnee:85,leftArmRaise:115,leftElbow:20,rightArmForward:30,rightElbow:80,headYaw:12}],
  ['recline','侧卧伸展 · 双臂打开',{bodyRoll:85,bodyYaw:-15,leftHip:0,rightHip:15,leftKnee:10,rightKnee:25,leftHipAbduct:8,rightHipAbduct:15,leftArmRaise:18,rightArmRaise:32,leftElbow:20,rightElbow:35,headYaw:-20}],
  ['recline','半侧卧 · 两腿错落',{bodyRoll:68,bodyYaw:55,leftHip:35,rightHip:65,leftKnee:55,rightKnee:115,leftArmRaise:95,leftElbow:100,rightArmForward:35,rightElbow:65,headYaw:-20}],
  ['recline','侧卧屈膝 · 抬臂迎光',{bodyRoll:-78,bodyYaw:38,leftHip:25,leftKnee:45,rightHip:90,rightKnee:120,leftArmRaise:40,leftElbow:95,rightArmRaise:118,rightElbow:12,headNod:-10}],
  ['recline','大幅侧倾 · 两腿错落',{bodyRoll:-60,bodyYaw:65,leftHip:68,rightHip:55,leftKnee:30,rightKnee:75,leftHipAbduct:-8,rightHipAbduct:15,leftArmRaise:105,leftElbow:65,rightArmForward:-25,headNod:20}],
  ['stand','侧面舒展 · 双臂斜上',{bodyYaw:85,leftArmRaise:70,rightArmRaise:105,leftElbow:20,rightElbow:45,leftHip:12,rightHip:-10,leftKnee:10,rightKnee:20,upperChestPitch:-8,headNod:-15}],
  ['stand','低头提踵 · 两臂前收',{bodyYaw:35,leftAnklePitch:-20,rightAnklePitch:-20,leftKnee:15,rightKnee:8,leftArmForward:42,rightArmForward:48,leftElbow:95,rightElbow:100,headNod:22}],
  ['walk','错步转身 · 一手向后',{bodyYaw:130,leftHip:35,rightHip:-15,leftKnee:35,rightKnee:45,leftArmForward:-35,rightArmRaise:22,rightElbow:88,neckYaw:-20,headYaw:-30}],
  ['floor','低位伸腿 · 侧倾展臂',{bodyPitch:-18,bodyYaw:-70,leftHip:92,rightHip:108,leftKnee:15,rightKnee:120,leftHipAbduct:20,bodyLean:-12,leftArmRaise:25,rightArmRaise:95,leftElbow:35,rightElbow:20,headYaw:25,bodyForwardLean:12}],
  ['kneel','半跪伸腿 · 开阔侧线',{bodyYaw:28,leftHip:50,leftKnee:12,leftHipAbduct:42,rightHip:10,rightKnee:140,leftArmRaise:80,rightArmRaise:8,leftElbow:45,rightElbow:20,headTilt:-8}],
  ['crouch','半蹲回眸 · 双臂低展',{bodyYaw:125,leftHip:75,rightHip:90,leftKnee:105,rightKnee:120,leftArmRaise:-8,rightArmRaise:8,leftElbow:20,rightElbow:35,neckYaw:-25,headYaw:-30}],
  ['floor','抱起一膝 · 抬头迎风',{bodyPitch:-18,bodyYaw:-22,leftHip:120,leftKnee:140,rightHip:95,rightKnee:25,leftArmForward:50,rightArmForward:35,leftElbow:115,rightElbow:85,headNod:-13,bodyForwardLean:12}],
  ['stand','背影迎风 · 交错双腿',{bodyYaw:178,leftHip:15,rightHip:-5,leftHipAbduct:-12,rightHipAbduct:5,leftKnee:25,rightKnee:8,leftArmRaise:48,rightArmRaise:72,leftElbow:75,rightElbow:45,headNod:-10}],
  ['walk','走近招呼 · 小幅抬膝',{bodyYaw:-18,leftHip:38,leftKnee:60,rightHip:-10,rightKnee:12,rightArmRaise:35,rightElbow:100,leftArmForward:-20,headTilt:8}],
  ['recline','侧躺长线 · 双臂舒展',{bodyRoll:88,bodyYaw:70,leftHip:5,rightHip:12,leftKnee:8,rightKnee:35,leftArmRaise:108,rightArmRaise:40,leftElbow:15,rightElbow:80,headYaw:-20}],
];
// 100 条手工基准 + 400 条网感构图变体 = 500 条
const studies = [...coreStudies, ...photographyStudiesExt];
export const photographyPresets = studies.map(([group,label,controls],index) => {
  const [family,posture,references] = groups[group];
  const [uiCategory] = photographyUiCategories[group] || [group];
  return {
    id:'PP-'+String(index+1).padStart(3,'0'),familyId:'PPF-'+String(index+1).padStart(3,'0'),galleryGroup:group,uiCategory,label,posture,
    scene:['photography',group === 'walk' ? 'travel-street' : group === 'floor' ? 'grass' : 'portrait'],
    emotion:['relaxed','editorial'],names:{zh:label,aliases:[family,label]},
    kind:'composed-recipe',tags:['摄影','人像',family,...label.split(' · ')],
    // Photography-purpose review, not a physics/contact or cross-outfit beauty score.
    photoVerified:true,review:{previewModel:'posa-model-02',method:'actual-avatar-contact-sheets',contactAccuracy:'not-certified'},
    body:{recipe:{kind:'authored-controls',basis:'bind-calibrated-arms/1',controls:{leftArmRaise:-40,rightArmRaise:-40,
      leftElbow:10,rightElbow:10,leftShoulderLift:-2,rightShoulderLift:-2,
      leftHandCurl:12,rightHandCurl:12,...controls,
      leftArmTwist:controls.leftElbow>60?70:0,rightArmTwist:controls.rightElbow>60?70:0}}},props:{required:[]},
    source:{type:'posa-authored-reference-study',version:'2.82-reference-v2',
      urls:references.map(key=>photographyReferences[key]),
      note:'参考整体姿态语言后独立编排；非源照片骨骼提取；接触、平衡和衣物须看实际渲染。'},
  };
});
export function validatePhotographyPresets() {
  if(photographyPresets.length!==500)throw Error('Expected 500 photography presets, got '+photographyPresets.length);
  const ids=new Set(),poses=new Set();
  for(const entry of photographyPresets){
    if(ids.has(entry.id))throw Error('Duplicate photography ID');ids.add(entry.id);
    const controls=entry.body.recipe.controls;
    if(!Object.values(controls).every(Number.isFinite))throw Error('Invalid photography controls');
    const signature=JSON.stringify(Object.entries(controls).sort(([a],[b])=>a.localeCompare(b)));
    if(poses.has(signature))throw Error('Duplicate photography pose');poses.add(signature);
  }
}
validatePhotographyPresets();
