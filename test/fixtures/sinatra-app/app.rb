require "sinatra"
require "json"

set :port, ENV.fetch("PORT", 4567)

get "/health" do
  content_type :json
  { status: "ok" }.to_json
end

get "/hello/:name" do
  "Hello, #{params[:name]}!"
end

post "/echo" do
  request.body.read
end
