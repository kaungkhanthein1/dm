/** The private bucket Elastic Beanstalk made for this account. Both sides work it out, so no address is written down. */
export async function liveAddress(aws: (...args: string[]) => Promise<{ stdout: string }>): Promise<string> {
  const region = process.env.AWS_DEFAULT_REGION || "ap-southeast-2";
  const { stdout } = await aws("sts", "get-caller-identity", "--query", "Account", "--output", "text");
  const account = stdout.trim();
  if (!/^\d{12}$/.test(account)) throw new Error("AWS did not say which account this is.");
  return `s3://elasticbeanstalk-${region}-${account}/dm-live`;
}
