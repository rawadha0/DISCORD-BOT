import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { 
  Client, 
  GatewayIntentBits, 
  Collection, 
  Events, 
  ActionRowBuilder, 
  ButtonBuilder, 
  ButtonStyle, 
  ComponentType 
} from 'discord.js';
import dotenv from 'dotenv';
import { db } from './src/db';
import { users } from './src/db/schema';
import { eq, sql } from 'drizzle-orm';

dotenv.config();

const app = express();
const PORT = 3000;

// Discord Bot Client Setup
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

// Simple memory store for bot status
const botStatus = {
  online: false,
  guilds: 0,
  users: 0,
  lastUpdate: new Date().toISOString(),
};

// Start Discord Bot
async function startBot() {
  const token = process.env.DISCORD_TOKEN;
  if (!token) {
    console.warn('DISCORD_TOKEN is not set. Bot will not start.');
    return;
  }

  client.once(Events.ClientReady, (c) => {
    console.log(`Ready! Logged in as ${c.user.tag}`);
    botStatus.online = true;
    botStatus.guilds = client.guilds.cache.size;
    botStatus.users = client.users.cache.size;
    botStatus.lastUpdate = new Date().toISOString();
  });

  // Basic leveling logic on message
  client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot || !message.guild) return;

    const userId = message.author.id;
    const [user] = await db.select().from(users).where(eq(users.id, userId));

    const xpToAdd = Math.floor(Math.random() * 10) + 5;

    if (!user) {
      await db.insert(users).values({
        id: userId,
        xp: xpToAdd,
        level: 0,
        balance: 100,
      });
    } else {
      let newXp = user.xp + xpToAdd;
      let newLevel = user.level;
      const xpToNextLevel = (newLevel + 1) * 100;

      if (newXp >= xpToNextLevel) {
        newLevel++;
        newXp = 0;
        message.reply(`🎉 Congratulations ${message.author}! You've reached Level **${newLevel}**!`);
      }

      await db.update(users)
        .set({ xp: newXp, level: newLevel })
        .where(eq(users.id, userId));
    }
  });

  // Interaction Handling
  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName, user } = interaction;
    const userId = user.id;

    try {
      // Ensure user exists in DB
      let [dbUser] = await db.select().from(users).where(eq(users.id, userId));
      if (!dbUser) {
        await db.insert(users).values({
          id: userId,
          xp: 0,
          level: 0,
          balance: 100,
        });
        const [reloaded] = await db.select().from(users).where(eq(users.id, userId));
        dbUser = reloaded;
      }

      if (commandName === 'profile') {
        const xpToNext = (dbUser.level + 1) * 100;
        const progress = Math.floor((dbUser.xp / xpToNext) * 100);

        await interaction.reply({
          embeds: [{
            title: `Nexus Profile: ${user.username}`,
            color: 0x4f46e5,
            thumbnail: { url: user.displayAvatarURL() },
            fields: [
              { name: 'Level', value: `📈 **${dbUser.level}**`, inline: true },
              { name: 'XP', value: `✨ **${dbUser.xp} / ${xpToNext}** (${progress}%)`, inline: true },
              { name: 'Balance', value: `💰 **$${dbUser.balance}**`, inline: true },
            ],
            footer: { text: 'Nexus System • Keep engaged to level up!' }
          }]
        });
      }

      if (commandName === 'daily') {
        const now = Date.now();
        const oneDay = 24 * 60 * 60 * 1000;

        if (dbUser.lastDaily && now - dbUser.lastDaily < oneDay) {
          const timeLeft = oneDay - (now - dbUser.lastDaily);
          const hours = Math.floor(timeLeft / (60 * 60 * 1000));
          const minutes = Math.floor((timeLeft % (60 * 60 * 1000)) / (60 * 1000));
          return interaction.reply({ 
            content: `⏳ You already claimed your daily reward. Come back in **${hours}h ${minutes}m**.`,
            ephemeral: true 
          });
        }

        const reward = Math.floor(Math.random() * 50) + 50;
        await db.update(users)
          .set({ 
            balance: dbUser.balance + reward,
            lastDaily: now 
          })
          .where(eq(users.id, userId));

        await interaction.reply(`🎁 You claimed your daily reward of **$${reward}**! Your new balance is **$${dbUser.balance + reward}**.`);
      }

      if (commandName === 'leaderboard') {
        const topUsers = await db.select().from(users).orderBy(users.level).limit(10);
        const list = topUsers.map((u, i) => `${i + 1}. <@${u.id}> - LVL ${u.level} | $${u.balance}`).join('\n');
        
        await interaction.reply({
          embeds: [{
            title: '🏆 Nexus Leaderboard',
            description: list || 'No data yet!',
            color: 0xf59e0b,
            footer: { text: 'Top members of all time' }
          }]
        });
      }

      if (commandName === 'tictactoe') {
        const opponent = interaction.options.getUser('opponent');
        if (!opponent || opponent.bot || opponent.id === userId) {
          return interaction.reply({ content: '❌ You must challenge another human player!', ephemeral: true });
        }

        const board = Array(9).fill(null);
        let currentPlayer = user;
        const players = [user, opponent];
        const symbols = ['❌', '⭕'];

        const createBoard = (disabled = false) => {
          const rows = [];
          for (let i = 0; i < 3; i++) {
            const row = new ActionRowBuilder<ButtonBuilder>();
            for (let j = 0; j < 3; j++) {
              const index = i * 3 + j;
              row.addComponents(
                new ButtonBuilder()
                  .setCustomId(`ttt_${index}`)
                  .setLabel(board[index] || '-')
                  .setStyle(board[index] === '❌' ? ButtonStyle.Danger : board[index] === '⭕' ? ButtonStyle.Primary : ButtonStyle.Secondary)
                  .setDisabled(disabled || !!board[index])
              );
            }
            rows.push(row);
          }
          return rows;
        };

        const checkWinner = () => {
          const wins = [
            [0, 1, 2], [3, 4, 5], [6, 7, 8], // Rows
            [0, 3, 6], [1, 4, 7], [2, 5, 8], // Cols
            [0, 4, 8], [2, 4, 6]             // Diagonals
          ];
          for (const [a, b, c] of wins) {
            if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
          }
          if (!board.includes(null)) return 'draw';
          return null;
        };

        const msg = await interaction.reply({
          content: `🎮 **Tic Tac Toe**: ${user} vs ${opponent}\nIt is ${currentPlayer}'s turn!`,
          components: createBoard(),
          fetchReply: true
        });

        const collector = msg.createMessageComponentCollector({
          componentType: ComponentType.Button,
          time: 120000 // 2 minutes
        });

        collector.on('collect', async i => {
          if (i.user.id !== currentPlayer.id) {
            return i.reply({ content: `It's not your turn! Wait for ${currentPlayer}.`, ephemeral: true });
          }

          const index = parseInt(i.customId.split('_')[1]);
          board[index] = symbols[players.indexOf(currentPlayer)];
          
          const winner = checkWinner();
          if (winner) {
            collector.stop(winner === 'draw' ? 'draw' : 'winner');
            
            if (winner === 'draw') {
              // Update both players with a draw
              await db.update(users).set({ tttDraws: sql`${users.tttDraws} + 1` }).where(eq(users.id, user.id));
              await db.update(users).set({ tttDraws: sql`${users.tttDraws} + 1` }).where(eq(users.id, opponent.id));
              
              const content = `🤝 **Tic Tac Toe**: It's a draw between ${user} and ${opponent}!`;
              return i.update({ content, components: createBoard(true) });
            } else {
              // winner is '❌' or '⭕'
              const winningPlayer = winner === '❌' ? user : opponent;
              const losingPlayer = winner === '❌' ? opponent : user;

              await db.update(users).set({ tttWins: sql`${users.tttWins} + 1` }).where(eq(users.id, winningPlayer.id));
              await db.update(users).set({ tttLosses: sql`${users.tttLosses} + 1` }).where(eq(users.id, losingPlayer.id));

              const content = `🏆 **Tic Tac Toe**: ${winningPlayer} won the game against ${losingPlayer}!`;
              return i.update({ content, components: createBoard(true) });
            }
          }

          currentPlayer = currentPlayer.id === user.id ? opponent : user;
          await i.update({
            content: `🎮 **Tic Tac Toe**: ${user} vs ${opponent}\nIt is ${currentPlayer}'s turn!`,
            components: createBoard()
          });
        });

        collector.on('end', (collected, reason) => {
          if (reason === 'time') {
            interaction.editReply({ content: '⏰ Game timed out.', components: createBoard(true) }).catch(() => {});
          }
        });
      }

      if (commandName === 'mafia') {
        const joinRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('mafia_join').setLabel('Join Game').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('mafia_start').setLabel('Start Game').setStyle(ButtonStyle.Success)
        );

        const players = new Set([userId]);
        const response = await interaction.reply({
          content: `🕵️ **Mafia**: ${user} started a game! Click below to join.\n**Players (1)**: <@${userId}>`,
          components: [joinRow],
          fetchReply: true
        });

        const collector = response.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60000 });

        collector.on('collect', async i => {
          if (i.customId === 'mafia_join') {
            players.add(i.user.id);
            await i.update({
              content: `🕵️ **Mafia**: Join up! Minimum 4 players needed.\n**Players (${players.size})**: ${Array.from(players).map(p => `<@${p}>`).join(', ')}`,
            });
          }

          if (i.customId === 'mafia_start') {
            if (i.user.id !== userId) return i.reply({ content: 'Only the host can start!', ephemeral: true });
            if (players.size < 4) return i.reply({ content: 'Need at least 4 players!', ephemeral: true });
            
            collector.stop('started');
            const playerList = Array.from(players);
            const roles = ['Mafia', 'Detective', 'Doctor', ...Array(playerList.length - 3).fill('Civilian')];
            const shuffledRoles = roles.sort(() => Math.random() - 0.5);

            await i.update({ content: '🎲 Distributing roles in DMs...', components: [] });

            for (let j = 0; j < playerList.length; j++) {
              const p = await client.users.fetch(playerList[j]);
              await p.send(`Your secret role in Nexus Mafia is: **${shuffledRoles[j]}**!`).catch(() => {});
            }

            await interaction.followUp('✅ Roles assigned! Check your DMs. Use secret channels to play. The game is now in your hands!');
          }
        });
      }

      if (['play', 'skip', 'stop'].includes(commandName)) {
        await interaction.reply({ 
          content: '🎵 Music system is currently in maintenance due to environment limitations. Stay tuned!',
          ephemeral: true 
        });
      }
    } catch (err) {
      console.error('Interaction error:', err);
      if (!interaction.replied) {
        await interaction.reply({ content: 'An error occurred while executing this command.', ephemeral: true });
      }
    }
  });

  try {
    await client.login(token);
  } catch (err) {
    console.error('Failed to login to Discord:', err);
    botStatus.online = false;
  }
}

async function main() {
  app.use(express.json());

  // API Routes
  app.get('/api/status', (req, res) => {
    res.json(botStatus);
  });

  app.get('/api/leaderboard', async (req, res) => {
    try {
      const topUsers = await db.select().from(users).orderBy(users.level).limit(10);
      // In a real app we'd map this to actual discord usernames if possible
      res.json(topUsers);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch leaderboard' });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Deploy commands (can be done on startup or manually)
  const { deployCommands } = await import('./src/bot/deploy');
  deployCommands();

  startBot();
}

main();
