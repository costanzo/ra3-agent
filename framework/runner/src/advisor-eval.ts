import { run, usage } from './advisor-eval-run';

void run(process.argv.slice(2))
  .then(result => {
    console.log(result ? JSON.stringify(result) : usage);
  })
  .catch(error => {
    // Do not echo arbitrary paths, configuration, response bodies or parser input.
    console.error(
      error instanceof Error && error.name === 'EvaluationError'
        ? error.message
        : '评测失败，请检查录制、模型配置和新报告目录',
    );
    process.exitCode = 1;
  });
