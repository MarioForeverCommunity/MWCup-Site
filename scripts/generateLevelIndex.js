import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { load, YAML11_SCHEMA } from 'js-yaml';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const levelsDir = path.join(__dirname, '../public/data/levels');
const yamlPath = path.join(__dirname, '../public/data/mwcup.yaml');
const specialLevelsPath = path.join(__dirname, '../public/data/specialLevels.json');
const levelSubjectsPath = path.join(__dirname, '../public/data/levelSubjects.json');
const indexPath = path.join(levelsDir, 'index.json');
const forceVersionRead = process.argv.includes('--force') || process.argv.includes('--force-version-read');
const output = [];
let versionReadCount = 0;
let versionCacheHitCount = 0;

// 加载 YAML 数据
let mwcupData = null;
try {
  const yamlContent = fs.readFileSync(yamlPath, 'utf8');
  mwcupData = load(yamlContent, { schema: YAML11_SCHEMA });
  console.log('Loaded YAML data successfully');
} catch (error) {
  console.error('Failed to load YAML data:', error);
  process.exit(1);
}

// 加载特殊关卡对应关系数据
let specialLevelsData = null;
try {
  const specialLevelsContent = fs.readFileSync(specialLevelsPath, 'utf8');
  specialLevelsData = JSON.parse(specialLevelsContent);
  console.log('Loaded special levels data successfully');
} catch (error) {
  console.error('Failed to load special levels data:', error);
  process.exit(1);
}

// 加载关卡题目对应关系数据
let levelSubjectsData = null;
try {
  const levelSubjectsContent = fs.readFileSync(levelSubjectsPath, 'utf8');
  levelSubjectsData = JSON.parse(levelSubjectsContent);
  console.log('Loaded level subjects data successfully');
} catch (error) {
  console.error('Failed to load level subjects data:', error);
  process.exit(1);
}

// 加载已有索引，复用首次生成时读取到的关卡内部版本，避免重复读取关卡文件
let existingIndexByPath = new Map();
try {
  if (fs.existsSync(indexPath)) {
    const existingIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (Array.isArray(existingIndex)) {
      existingIndexByPath = new Map(
        existingIndex
          .filter(entry => entry && entry.path)
          .map(entry => [entry.path, entry])
      );
      console.log(`Loaded existing level index with ${existingIndex.length} entries`);
    }
  }
} catch (error) {
  console.warn('Failed to load existing level index for version cache:', error.message);
}

/**
 * 从文件路径中提取年份和轮次信息
 */
function extractYearAndRound(filePath) {
  // 匹配路径中的年份，如 "2020年第九届"
  const yearMatch = filePath.match(/(\d{4})年/);
  const year = yearMatch ? yearMatch[1] : null;

  // 匹配轮次，如 "初赛"、"复赛"、"决赛" 等
  const roundPatterns = {
    '预赛': ['预赛', '预选赛'],
    '热身赛': ['热身赛'],
    '资格赛': ['资格赛', '小组资格赛'],
    '小组赛': ['小组赛'],
    '初赛': ['初赛'],
    '复赛': ['复赛'],
    '四分之一决赛': ['四分之一决赛'],
    '半决赛': ['半决赛'],
    '正赛': ['正赛'],
    '决赛': ['决赛'],
  };

  let roundType = null;
  for (const [type, patterns] of Object.entries(roundPatterns)) {
    for (const pattern of patterns) {
      if (filePath.includes(pattern)) {
        roundType = type;
        break;
      }
    }
    if (roundType) break;
  }

  return { year, roundType };
}

/**
 * 根据年份、轮次、选手码和文件路径查找选手信息
 */
function findPlayerInfo(year, roundType, playerCode, mwcupData, filePath) {
  if (!year || !mwcupData?.season?.[year]) {
    return null;
  }
  const yearData = mwcupData.season[year];
  const rounds = yearData.rounds;
  if (!rounds) return null;
  const specificRound = extractSpecificRound(filePath, roundType);
  // 2012年特殊处理：优先根据文件路径中的轮次信息匹配
  if (parseInt(year) === 2012 && roundType === '初赛' && specificRound) {
    let targetRoundKey = null;
    if (specificRound === '第一轮') {
      targetRoundKey = 'I1';
    } else if (specificRound === '第二轮') {
      targetRoundKey = 'I2';
    }
    if (targetRoundKey && rounds[targetRoundKey]) {
      const playerInfo = findPlayerInRound(rounds[targetRoundKey].players, playerCode);
      if (playerInfo) {
        return {
          year: parseInt(year),
          roundKey: targetRoundKey,
          roundType: roundType,
          playerName: playerInfo.name,
          playerCode: playerInfo.matchedCode || playerCode,
          matchedCode: playerInfo.matchedCode || playerCode,
          groupCode: playerInfo.group
        };
      }
    }
  }
  // 优先严格匹配轮次
  for (const [roundKey, roundData] of Object.entries(rounds)) {
    if (!roundData.players) continue;
    let roundTypeMatches = false;
    let actualRoundKey = roundKey;
    // 检查是否是逗号分隔的多轮次键，如 "G1,G2,G3,G4"
    const isArrayKey = roundKey.includes(',');
    if (isArrayKey) {
      const keyArray = roundKey.split(',').map(k => k.trim());
      roundTypeMatches = keyArray.some(key => {
        if (key.startsWith('P1')) return roundType === '热身赛' || roundType === '预赛';
        if (key.startsWith('P2')) return roundType === '资格赛';
        if (key.startsWith('G')) return roundType === '小组赛';
        if (key.startsWith('I')) return roundType === '初赛';
        if (key.startsWith('R')) return roundType === '复赛';
        if (key.startsWith('Q')) return roundType === '四分之一决赛';
        if (key.startsWith('S')) return roundType === '半决赛';
        if (key.startsWith('F')) return roundType === '决赛' || roundType === '正赛';
        return false;
      });
      if (roundTypeMatches && specificRound) {
        let matchingKey = null;
        if (specificRound === '第一轮' || specificRound === '第一题') matchingKey = keyArray.find(key => key.endsWith('1'));
        else if (specificRound === '第二轮' || specificRound === '第二题') matchingKey = keyArray.find(key => key.endsWith('2'));
        else if (specificRound === '第三轮' || specificRound === '第三题') matchingKey = keyArray.find(key => key.endsWith('3'));
        else if (specificRound === '第四轮' || specificRound === '第四题') matchingKey = keyArray.find(key => key.endsWith('4'));
        actualRoundKey = matchingKey || keyArray[0];
      } else {
        actualRoundKey = keyArray[0];
      }
    } else {
      if (roundKey.startsWith('P1')) roundTypeMatches = roundType === '热身赛' || roundType === '预赛';
      else if (roundKey.startsWith('P2')) roundTypeMatches = roundType === '资格赛';
      else if (roundKey.startsWith('G')) roundTypeMatches = roundType === '小组赛';
      else if (roundKey.startsWith('I')) roundTypeMatches = roundType === '初赛';
      else if (roundKey.startsWith('R')) roundTypeMatches = roundType === '复赛';
      else if (roundKey.startsWith('Q')) roundTypeMatches = roundType === '四分之一决赛';
      else if (roundKey.startsWith('S')) roundTypeMatches = roundType === '半决赛';
      else if (roundKey.startsWith('F')) roundTypeMatches = roundType === '决赛' || roundType === '正赛';
    }
    const playerInfo = findPlayerInRound(roundData.players, playerCode);
    if (playerInfo && (roundTypeMatches || !roundType)) {
      return {
        year: parseInt(year),
        roundKey: actualRoundKey,
        roundType,
        playerName: playerInfo.name,
        playerCode: playerInfo.matchedCode || playerCode,
        matchedCode: playerInfo.matchedCode || playerCode,
        groupCode: playerInfo.group
      };
    }
  }
  // 宽松兜底：遍历所有轮次，找到第一个有该选手码的
  for (const [roundKey, roundData] of Object.entries(rounds)) {
    if (!roundData.players) continue;
    const playerInfo = findPlayerInRound(roundData.players, playerCode);
    if (playerInfo) {
      let finalRoundKey = roundKey;      // 如果是逗号分隔的多轮次 roundKey，尝试根据具体轮次匹配
      const isArrayKey = roundKey.includes(',');        if (isArrayKey && specificRound) {
        const keyArray = roundKey.split(',').map(k => k.trim());
        let matchingKey = null;
        if (specificRound === '第一轮' || specificRound === '第一题') matchingKey = keyArray.find(key => key.endsWith('1'));
        else if (specificRound === '第二轮' || specificRound === '第二题') matchingKey = keyArray.find(key => key.endsWith('2'));
        else if (specificRound === '第三轮' || specificRound === '第三题') matchingKey = keyArray.find(key => key.endsWith('3'));
        else if (specificRound === '第四轮' || specificRound === '第四题') matchingKey = keyArray.find(key => key.endsWith('4'));
        finalRoundKey = matchingKey || keyArray[0];
      } else if (isArrayKey) {
        const keyArray = roundKey.split(',').map(k => k.trim());
        finalRoundKey = keyArray[0];
      }

      return {
        year: parseInt(year),
        roundKey: finalRoundKey,
        roundType: roundType,
        playerName: playerInfo.name,
        playerCode: playerInfo.matchedCode || playerCode,
        matchedCode: playerInfo.matchedCode || playerCode,
        groupCode: playerInfo.group
      };
    }
  }
  return null;
}

/**
 * 从文件路径中提取具体的轮次信息
 */
function extractSpecificRound(filePath, roundType) {
  if (!filePath) {
    return null;
  }

  // 分析文件路径，重点关注路径目录部分而非文件名
  const parts = filePath.split(/[/\\]/);
  const fileDirs = parts.slice(0, -1); // 获取除文件名外的所有目录部分

  // 先从目录路径中查找轮次信息（优先级更高）
  const dirPath = fileDirs.join('/').toLowerCase();
  if (dirPath.includes('第一轮') || dirPath.includes('第一题')) {
    return '第一轮';
  } else if (dirPath.includes('第二轮') || dirPath.includes('第二题')) {
    return '第二轮';
  } else if (dirPath.includes('第三轮') || dirPath.includes('第三题')) {
    return '第三轮';
  } else if (dirPath.includes('第四轮') || dirPath.includes('第四题')) {
    return '第四轮';
  }

  // 如果目录路径中没有找到，再从整个路径（包括文件名）中查找
  const pathLower = filePath.toLowerCase();
  if (pathLower.includes('第一轮') || pathLower.includes('第一题')) {
    return '第一轮';
  } else if (pathLower.includes('第二轮') || pathLower.includes('第二题')) {
    return '第二轮';
  } else if (pathLower.includes('第三轮') || pathLower.includes('第三题')) {
    return '第三轮';
  } else if (pathLower.includes('第四轮') || pathLower.includes('第四题')) {
    return '第四轮';
  }

  // 如果没有明确的轮次描述，尝试从路径段落中提取数字
  const pathSegments = filePath.split(/[/\\]/).filter(seg => seg.length > 0);
  for (const segment of pathSegments) {
    const segLower = segment.toLowerCase();
    // 匹配包含轮次信息的段落，如 "小组赛第一轮"、"初赛1"等
    if (segLower.includes(roundType) || (roundType && segLower.includes('赛'))) {
      if (segLower.includes('1') || segLower.includes('一')) {
        return '第一轮';
      } else if (segLower.includes('2') || segLower.includes('二')) {
        return '第二轮';
      } else if (segLower.includes('3') || segLower.includes('三')) {
        return '第三轮';
      } else if (segLower.includes('4') || segLower.includes('四')) {
        return '第四轮';
      }
    }

    // 匹配"题"的相关描述
    if (segLower.includes('题')) {
      if (segLower.includes('1') || segLower.includes('一')) {
        return '第一题';
      } else if (segLower.includes('2') || segLower.includes('二')) {
        return '第二题';
      } else if (segLower.includes('3') || segLower.includes('三')) {
        return '第三题';
      } else if (segLower.includes('4') || segLower.includes('四')) {
        return '第四题';
      }
    }
  }

  return null;
}

/**
 * 在轮次数据中查找选手（递归，兼容大小写和空格）
 */
function findPlayerInRound(playersData, playerCode) {
  if (!playerCode) return null;
  const codeNorm = playerCode.trim().toLowerCase();
  if (Array.isArray(playersData)) {
    for (const player of playersData) {
      if (typeof player === 'string' && player.trim().toLowerCase() === codeNorm) {
        return { name: player, group: null, matchedCode: player };
      }
    }
  } else if (typeof playersData === 'object' && playersData !== null) {
    for (const [key, value] of Object.entries(playersData)) {
      // 1. 直接匹配选手码（数字或字母）
      if (key.trim().toLowerCase() === codeNorm) {
        // value 是字符串，直接返回真实选手名
        if (typeof value === 'string') {
          return { name: value, group: null, matchedCode: key };
        }
        // value 是对象，尝试递归（如分组结构）
        if (typeof value === 'object' && value !== null) {
          // 递归查找分组下的选手码
          const found = findPlayerInRound(value, playerCode);
          if (found) {
            return { ...found, group: found.group || key };
          }
        }
        // 兜底：返回 key 作为 name
        return { name: key, group: null, matchedCode: key };
      }
      // 2. 匹配选手名称（用于用户名前缀的情况）
      if (typeof value === 'string' && value.trim().toLowerCase() === codeNorm) {
        return { name: value, group: null, matchedCode: key };
      }
      // 3. 如果值是对象，递归查找
      if (typeof value === 'object' && value !== null) {
        const found = findPlayerInRound(value, playerCode);
        if (found) {
          return { ...found, group: found.group || key };
        }
      }
    }
    // 4. 嵌套分组查找
    for (const [groupKey, groupValue] of Object.entries(playersData)) {
      if (typeof groupValue === 'object' && groupValue !== null) {
        for (const [playerKey, playerName] of Object.entries(groupValue)) {
          if (playerKey.trim().toLowerCase() === codeNorm) {
            return { name: typeof playerName === 'string' ? playerName : playerKey, group: groupKey, matchedCode: playerKey };
          }
        }
      }
    }
  }
  return null;
}

// 个别多关卡文件夹的源文件是压缩包，解压出的关卡文件保留了错误的时间戳
// （如 2003 年）。这类文件夹改用随包保存的压缩包本身的更新时间。压缩包与
// 关卡文件同放 levels/ 下（该目录被 .gitignore，压缩包不进版本库）。
const MTIME_OVERRIDES = [
  {
    folder: '2013年第二届/小组赛第三轮/A3-a big war（更正版本）',
    archive: 'A3-a big war（更正版本）.zip',
  },
];

function resolveMtime(relativePath, stat) {
  for (const rule of MTIME_OVERRIDES) {
    if (!relativePath.startsWith(`${rule.folder}/`)) continue;
    const archivePath = path.join(levelsDir, rule.folder, rule.archive);
    if (!fs.existsSync(archivePath)) continue;
    return fs.statSync(archivePath).mtime.toISOString();
  }
  return stat.mtime.toISOString();
}

function walk(dir, relativePath = '', parentFolderPlayerCode = null, parentFolderInfo = null) {
  const files = fs.readdirSync(dir, { withFileTypes: true });
  for (const file of files) {
    const fullPath = path.join(dir, file.name);
    const fileRelativePath = path.join(relativePath, file.name).replace(/\\/g, '/');
    if (file.isDirectory()) {

      // 检查是否是多关卡题的选手文件夹（格式：选手码-名称）
      const folderPlayerCode = extractPlayerCode(file.name);
      const isPlayerFolder = folderPlayerCode && isMultiLevelRound(fileRelativePath);

      if (isPlayerFolder) {
        console.log(`Detected multi-level player folder: ${file.name} (player code: ${folderPlayerCode}, path: ${fileRelativePath})`);
        // 记录多关卡题文件夹信息
        const folderInfo = {
          folderName: file.name,
          folderPath: fileRelativePath,
          playerCode: folderPlayerCode
        };
        walk(fullPath, fileRelativePath, folderPlayerCode, folderInfo);
      } else {
        walk(fullPath, fileRelativePath, parentFolderPlayerCode);
      }
    } else {
      // 只处理关卡文件，跳过说明文件等
      if (file.name.endsWith('.smwl') || file.name.endsWith('.smws') || file.name.endsWith('.mfl') || file.name.endsWith('.MFL') || file.name.endsWith('.mfs')) {
        // 先提取年份和轮次信息，用于选手码识别
        const { year, roundType } = extractYearAndRound(fileRelativePath);
        // 优先使用父文件夹的选手码（多关卡题情况），否则从文件名提取
        const playerCode = parentFolderPlayerCode || extractPlayerCode(file.name, year, roundType, mwcupData);
        // 只有能提取到有效选手码的文件才添加到索引中
        if (playerCode) {
          const stat = fs.statSync(fullPath);
          const playerInfo = findPlayerInfo(year, roundType, playerCode, mwcupData, fileRelativePath);
          // 根据后缀名判断是否为多关卡文件
          const isMultiLevelFile = file.name.endsWith('.mfs') || file.name.endsWith('.smws');
          // 新增：精细化 roundType
          const refinedRoundType = refineRoundType(playerInfo?.roundType || roundType, playerInfo?.roundKey, year ? parseInt(year) : null);
          // 获取题目代号
          const subject = getSubject(year, refinedRoundType, playerInfo?.matchedCode || playerCode);
          // 获取 MW 版本；范围/多版本字段才会读取关卡文件内部版本
          const mwVersion = resolveMwVersion(
            year,
            playerInfo?.roundKey || null,
            fullPath,
            existingIndexByPath.get(fileRelativePath)
          );

          const levelFile = {
            name: file.name,
            path: fileRelativePath,
            mtime: resolveMtime(fileRelativePath, stat),
            size: stat.size,
            playerCode: playerInfo?.matchedCode || playerCode,
            // 新增的关联信息
            year: year ? parseInt(year) : null,
            roundType: refinedRoundType,
            playerName: playerInfo?.playerName || null,
            roundKey: playerInfo?.roundKey || null,
            groupCode: playerInfo?.groupCode || null,
            subject: subject,
            mwVersion: mwVersion.value,
            mwVersionSource: mwVersion.source,
            // 是否找到了完整的选手信息
            hasPlayerInfo: !!playerInfo,
            // 标记是否来自多关卡题文件夹或是多关卡文件类型
            isMultiLevel: !!parentFolderPlayerCode || isMultiLevelFile,
            // 多关卡文件夹信息
            multiLevelFolder: parentFolderPlayerCode ? {
              folderName: parentFolderInfo?.folderName || null,
              folderPath: parentFolderInfo?.folderPath || null,
              playerCode: parentFolderInfo?.playerCode || parentFolderPlayerCode
            } : null
          };
          output.push(levelFile);

          if (playerInfo) {
            const multiLevelFlag = parentFolderPlayerCode ? ' [Multi-Level]' : '';
            console.log(`✓ ${playerCode} -> ${playerInfo.playerName} (${year} ${roundType})${multiLevelFlag}`);
          } else {
            const multiLevelFlag = parentFolderPlayerCode ? ' [Multi-Level]' : '';
            console.log(`? ${playerCode} -> Unknown player (${year} ${roundType})${multiLevelFlag}`);
          }
        } else {
          console.log(`Skipping file with invalid naming: ${file.name}`);
        }
      }
    }
  }
}

function extractPlayerCode(filename, year = null, roundType = null, mwcupData = null) {
  // 查找第一个横杠的位置（支持英文-和中文—）
  const dashIndex = Math.min(
    ...['-', '—'].map(ch => {
      const idx = filename.indexOf(ch);
      return idx === -1 ? Infinity : idx;
    })
  );
  // 查找第一个横杠的位置
  if (dashIndex === -1) {
    // 没有横杠，尝试匹配决赛单字母格式：M, W, S, P
    const singleMatch = filename.match(/^([MWSP])[\s.]|^([MWSP])$/i);
    if (singleMatch) {
      return (singleMatch[1] || singleMatch[2]);
    }
    return null;
  }

  // 获取第一个横杠前的字符串
  const prefix = filename.substring(0, dashIndex);

  // 检查是否是特殊文件（从特殊关卡数据中查找）
  if (specialLevelsData && year && roundType) {
    const yearData = specialLevelsData.specialLevels[String(year)];
    if (yearData) {
      // 先尝试精确匹配roundType
      const roundData = yearData[roundType];
      if (roundData) {
        const specialLevel = roundData.find(level => level.filename === filename);
        if (specialLevel) {
          return specialLevel.playerCode;
        }
      }

      // 如果精确匹配失败，尝试包含匹配（用于2012年等特殊情况）
      for (const [key, data] of Object.entries(yearData)) {
        if (key.includes(roundType)) {
          const specialLevel = data.find(level => level.filename === filename);
          if (specialLevel) {
            return specialLevel.playerCode;
          }
        }
      }
    }
  }

  // 排除一些明显不是选手码的前缀
  const excludePatterns = [
    /^\d{4}$/, // 年份 (如 2019)
    /^模板关卡/,
    /^模板/i, // 模板关卡
  ];

  if (excludePatterns.some(pattern => pattern.test(prefix))) {
    return null;
  }

  // 特殊文件名检查：排除明显的模板或示例文件
  const excludeFullNames = [
    /复刻/i,
  ];

  if (excludeFullNames.some(pattern => pattern.test(filename))) {
    return null;
  }

  // 优先策略：如果有YAML数据，先尝试用完整前缀作为用户名在当前年份和轮次中查找
  if (mwcupData && year && roundType) {
    const playerInfo = findPlayerInfo(year, roundType, prefix, mwcupData, '');
    if (playerInfo) {
      // 找到了完整用户名匹配，直接返回
      return prefix;
    }
  }

  // 在横杠前的字符串中按优先级寻找选手码模式

  // 1. 优先匹配数字前缀格式：1A, 2B, 3A 等（四分之一决赛等常用格式）
  const numPrefixMatch = prefix.match(/(\d+[A-Z])/gi);
  if (numPrefixMatch) {
    return numPrefixMatch[numPrefixMatch.length - 1];
  }

  // 2. 匹配标准选手码格式：A1, B2, C3, M, W, S, P 等
  const standardMatch = prefix.match(/([A-Z]\d*)/gi);
  if (standardMatch) {
    // 取第一个完整匹配
    return standardMatch[0];
  }

  // 3. 匹配纯数字格式：1, 2, 3 等（作为后备）
  const numOnlyMatch = prefix.match(/(\d+)/g);
  if (numOnlyMatch) {
    return numOnlyMatch[numOnlyMatch.length - 1];
  }

  return null;
}

/**
 * 判断文件路径是否属于多关卡题的轮次
 */
function isMultiLevelRound(filePath) {
  // 2013年第二届小组赛第三轮
  if (filePath.includes('2013年第二届') && filePath.includes('小组赛第三轮')) {
    return true;
  }

  // 2014年第三届决赛
  if (filePath.includes('2014年第三届') && filePath.includes('决赛')) {
    return true;
  }

  // 2016年第五届决赛
  if (filePath.includes('2016年第五届') && filePath.includes('决赛')) {
    return true;
  }

  // 2017年第六届半决赛
  if (filePath.includes('2017年第六届') && filePath.includes('半决赛')) {
    return true;
  }

  // 2020年第九届决赛
  if (filePath.includes('2020年第九届') && filePath.includes('决赛')) {
    return true;
  }

  // 根据文件后缀判断（.mfs 或 .smws 后缀的文件被认为是多关卡题）
  if (filePath.toLowerCase().endsWith('.mfs') || filePath.toLowerCase().endsWith('.smws')) {
    return true;
  }

  return false;
}

/**
 * 根据年份、轮次和选手码获取题目名称
 */
function getSubject(year, roundType, playerCode) {
  if (!levelSubjectsData || !year || !roundType || !playerCode) {
    return null;
  }
  const yearData = levelSubjectsData.levelSubjects[String(year)];
  if (!yearData) {
    return null;
  }
  const roundData = yearData[roundType];
  if (!roundData) {
    return null;
  }
  const subjectInfo = roundData.find(item => item.playerCode === playerCode);
  if (!subjectInfo) {
    return null;
  }

  // 从mwcupData中获取题目名称
  const subjectCode = subjectInfo.subject;
  if (!mwcupData?.season?.[year]?.rounds) {
    return subjectCode;
  }

  // 查找对应的轮次
  let roundKey = null;
  const rounds = mwcupData.season[year].rounds;
  for (const [key, _data] of Object.entries(rounds)) {
    if (key.startsWith('P1') && (roundType === '热身赛' || roundType === '预赛')) {
      roundKey = key;
      break;
    }
    if (key.startsWith('P2') && roundType === '资格赛') {
      roundKey = key;
      break;
    }
  }

  if (!roundKey || !rounds[roundKey]?.subjects) {
    return subjectCode;
  }

  // 返回题目名称
  return rounds[roundKey].subjects[subjectCode] || subjectCode;
}

/**
 * 根据 roundKey 精细化 roundType
 */
function refineRoundType(roundType, roundKey, year) {
  if (!roundKey) return roundType;
  // 2019年小组赛特殊处理
  if (year === 2019 && roundKey.startsWith('G')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `小组赛第${['一','二','三','四'][idx-1]||idx}题`;
    }
  }
  if (roundKey.startsWith('G')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `小组赛第${['一','二','三','四'][idx-1]||idx}轮`;
    }
  }
  if (roundKey.startsWith('I')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      // 2012年的初赛使用"轮"而不是"题"
      if (year === 2012) {
        return `初赛第${['一','二','三','四'][idx-1]||idx}轮`;
      }
      return `初赛第${['一','二','三','四'][idx-1]||idx}题`;
    }
  }
  if (roundKey.startsWith('R')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `复赛第${['一','二','三'][idx-1]||idx}题`;
    }
  }
  if (roundKey.startsWith('Q')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `四分之一决赛第${['一','二'][idx-1]||idx}轮`;
    }
  }
  if (roundKey.startsWith('S')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `半决赛第${['一','二'][idx-1]||idx}轮`;
    }
  }
  if (roundKey.startsWith('F') && roundKey !== 'F') {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      return `正赛第${['一','二','三'][idx-1]||idx}题`;
    }
  }
  return roundType;
}

/**
 * 获取某届次某轮次的 SMWP 版本配置；轮次未配置时回退到赛季级配置
 */
function getSmwpVersionFromYaml(year, roundKey) {
  const yearKey = year ? String(year) : null;
  const season = yearKey ? mwcupData?.season?.[yearKey] : null;
  if (!season) return null;

  let raw = season.smwp_version ?? null;
  if (roundKey && season.rounds) {
    for (const [configKey, roundData] of Object.entries(season.rounds)) {
      const keys = configKey.split(',').map(key => key.trim());
      if (keys.includes(roundKey)) {
        if (roundData.smwp_version !== undefined) {
          raw = roundData.smwp_version;
        }
        break;
      }
    }
  }
  return raw;
}

/**
 * 带加号（范围版本）或数组（多版本）需要读取关卡文件确认实际版本
 */
function shouldReadVersionFromLevel(raw) {
  if (Array.isArray(raw)) return true;
  return typeof raw === 'string' && raw.includes('+');
}

/**
 * 将 YAML 版本值格式化为 1.7.8 这类形式
 */
function formatSmwpVersion(raw) {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) return formatSmwpVersion(raw[0]);
  const value = String(raw).trim().replace(/^v/i, '').replace(/\+$/, '').trim();
  return value || null;
}

/**
 * 不写入关卡文件，仅读取 gzip 压缩包或纯文本中的 version=1708 字段
 */
function readVersionFromLevelFile(fullPath) {
  try {
    const buffer = fs.readFileSync(fullPath);
    const isGzip = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
    const content = isGzip
      ? zlib.gunzipSync(buffer).toString('latin1')
      : buffer.toString('latin1');
    const match = content.match(/(?:^|[\r\n])version=(\d{4})[ \t]*(?=\r?\n|$)/i);
    if (!match) return null;

    const code = match[1];
    const major = code[0];
    const minor = code[1];
    const patch = parseInt(code.slice(2), 10);
    if (!major || !minor || Number.isNaN(patch)) return null;
    return `${major}.${minor}.${patch}`;
  } catch (error) {
    console.warn(`Failed to read version from level file ${fullPath}:`, error.message);
    return null;
  }
}

/**
 * 计算关卡的 MW 版本显示值及其来源
 */
function resolveMwVersion(year, roundKey, fullPath, existingEntry) {
  const numericYear = year ? parseInt(year, 10) : null;
  if (numericYear !== null && numericYear <= 2016) {
    return { value: 'MW 4.4', source: 'mw44' };
  }

  const raw = getSmwpVersionFromYaml(year, roundKey);
  if (!shouldReadVersionFromLevel(raw)) {
    const formatted = formatSmwpVersion(raw);
    return formatted
      ? { value: `SMWP v${formatted}`, source: 'yaml' }
      : { value: null, source: null };
  }

  // 首次生成时读取并写入索引；后续除非强制，否则直接复用索引中的结果
  // file-fallback 表示已读过文件但内部没有 version 字段，同样不再重复读取
  const cachedFromFile = existingEntry?.mwVersionSource === 'file' ||
    existingEntry?.mwVersionSource === 'file-fallback';
  if (!forceVersionRead && cachedFromFile && existingEntry.mwVersion) {
    versionCacheHitCount++;
    return { value: existingEntry.mwVersion, source: existingEntry.mwVersionSource };
  }

  versionReadCount++;
  const version = readVersionFromLevelFile(fullPath);
  if (version) {
    return { value: `SMWP v${version}`, source: 'file' };
  }

  const formatted = formatSmwpVersion(raw);
  return formatted
    ? { value: `SMWP v${formatted}`, source: 'file-fallback' }
    : { value: null, source: 'file-fallback' };
}

try {
  if (!fs.existsSync(levelsDir)) {
    console.error('Levels directory not found:', levelsDir);
    process.exit(1);
  }

  walk(levelsDir);

  fs.writeFileSync(indexPath, JSON.stringify(output, null, 2), 'utf-8');

  console.log(`Level index generated with ${output.length} files.`);
  console.log(`Level versions read from files: ${versionReadCount}, reused from index: ${versionCacheHitCount}.`);
  console.log('Index saved to:', indexPath);
} catch (error) {
  console.error('Error generating level index:', error);
  process.exit(1);
}
